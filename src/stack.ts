// A project's compose stack beside the box: the human's compose files, frozen once into stack.json, reset before every judging run.
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { posixPath } from './os.js';
import { addedUnder } from './gate.js';
import { containerOf, labelsOf, runtimeOf } from './sandbox.js';
import { pinnedFile, scratchDir, stackFile } from './scratch.js';
import { acquire } from './workspace.js';
import { WORK_DIR, type Compose, type Workflow } from './workflow.js';

// Compose's own resolved JSON (`config --format json`).
export type Resolved = Record<string, any>;

// The stack's project name: the box's, lowercased, dots to dashes (compose refuses both).
export const stackName = (cwd: string): string => `${containerOf(cwd)}-stack`.toLowerCase().replace(/\./g, '-');

// The listed services and every service they depend on, sorted.
export function started(resolved: Resolved, services: string[]): string[] {
  const seen = new Set<string>();
  const visit = (s: string): void => {
    if (seen.has(s)) return;
    seen.add(s);
    for (const d of Object.keys(resolved.services?.[s]?.depends_on ?? {})) visit(d);
  };
  services.forEach(visit);
  return [...seen].sort();
}

// The compose files and each started service's build context, extra contexts and Dockerfile, relative to the checkout.
export function pinnedSet(resolved: Resolved, cwd: string, compose: Compose): string[] {
  const paths = [...compose.files];
  for (const s of started(resolved, compose.services)) {
    const build = resolved.services[s].build;
    if (!build) continue;
    paths.push(build.context, resolve(build.context, build.dockerfile ?? 'Dockerfile'));
    for (const c of Object.values(build.additional_contexts ?? {}) as string[]) if (isAbsolute(c)) paths.push(c);
  }
  const rel = paths.map(p => posixPath(isAbsolute(p) ? relative(cwd, p) : p));
  return [...new Set(rel)].sort();
}

// One service frozen: no container name, binds read-only; boxed, no port and the stack network only.
function frozenService(service: Resolved, boxed: boolean): Resolved {
  const { container_name: _n, ports, networks, ...rest } = service;
  const volumes = service.volumes?.map((v: Resolved) => (v.type === 'bind' ? { ...v, read_only: true } : v));
  return { ...rest, ...(volumes ? { volumes } : {}), ...(boxed ? { networks: { stack: null } } : { ...(ports ? { ports } : {}), ...(networks ? { networks } : {}) }) };
}

// The resolved config as the stack runs it: named volumes under the stack's name; boxed, on the external network `name` only; every service and volume under the `own` labels, for the sweep.
export function freeze(resolved: Resolved, name: string, boxed: boolean, own: Record<string, string> = {}): Resolved {
  const labelled = (part: Resolved): Resolved => ({ ...part, labels: { ...part.labels, ...own } });
  const services = Object.fromEntries(Object.entries(resolved.services ?? {}).map(([k, s]) => [k, labelled(frozenService(s as Resolved, boxed))]));
  const volumes = Object.fromEntries(Object.entries(resolved.volumes ?? {}).map(([k, v]) => [k, { ...labelled(v as Resolved), name: `${name}_${k}` }]));
  const networks = boxed ? { stack: { name, external: true } } : resolved.networks;
  return { ...resolved, services, volumes, ...(networks ? { networks } : {}) };
}

// The real path of a source compose may still create: its nearest existing parent's, the rest appended.
const realOf = (path: string): string => existsSync(path) ? realpathSync(path) : join(realOf(dirname(path)), path.slice(dirname(path).length));

const inside = (path: string, dir: string): boolean => path === dir || path.startsWith(dir + sep);

// Every bind's real path inside the checkout and outside .git and the engine's work dir; the first offender.
export function bindProblem(frozen: Resolved, cwd: string): string | null {
  const root = realpathSync(cwd);
  const banned = ['.git', WORK_DIR].map(d => join(root, d));
  for (const [name, service] of Object.entries(frozen.services ?? {}) as [string, Resolved][]) {
    for (const v of service.volumes ?? []) {
      if (v.type !== 'bind') continue;
      const real = realOf(v.source);
      if (!inside(real, root) || banned.some(d => inside(real, d))) return `${name}: ${v.source} resolves to ${real}`;
    }
  }
  return null;
}

// Keys that reach past a service's container.
const REACH = ['privileged', 'cap_add', 'devices', 'pid', 'ipc', 'security_opt', 'userns_mode', 'network_mode'];

const UNSUPPORTED = /^\s*(include|extends|env_file|configs|secrets)\s*:/m;

// What the stack does not support yet, the first named: a key in a raw file, a started service reaching past its container or built from the whole checkout, an external or driver_opts volume.
export function fileProblem(cwd: string, compose: Compose, resolved: Resolved): string | null {
  for (const f of compose.files) {
    const hit = UNSUPPORTED.exec(readFileSync(join(cwd, f), 'utf-8'));
    if (hit) return `${f}: ${hit[1]} is not supported`;
  }
  for (const s of started(resolved, compose.services)) {
    const reach = REACH.find(k => resolved.services[s][k] !== undefined);
    if (reach) return `${s}: ${reach} is not supported`;
    const context = resolved.services[s].build?.context;
    if (context && resolve(context) === resolve(cwd)) return `${s}: build context is the whole checkout`;
  }
  for (const [k, v] of Object.entries(resolved.volumes ?? {}) as [string, Resolved][]) {
    if (v.driver_opts) return `volume ${k}: driver_opts are not supported`;
    if (v.external) return `volume ${k}: external volumes are not supported`;
  }
  return null;
}

// Boxed, compose sees an empty env file and only the runtime's own variables: `${VAR}` reads no host secret and no landed `.env`.
const envFile = (cwd: string): string => join(scratchDir(cwd), 'stack.env');
const SAFE = ['PATH', 'HOME', 'XDG_RUNTIME_DIR', 'DOCKER_HOST', 'CONTAINER_HOST'];

// One compose call on the stack's project, run from the scratch folder (no compose file of the checkout's is read unasked).
function compose(cwd: string, args: string[], timeout?: number): SpawnSyncReturns<string> {
  const boxed = existsSync(envFile(cwd));
  const env = boxed ? Object.fromEntries(SAFE.filter(k => process.env[k]).map(k => [k, process.env[k] as string])) : process.env;
  return spawnSync(runtimeOf() as string, ['compose', '-p', stackName(cwd), ...(boxed ? ['--env-file', envFile(cwd)] : []), ...args], { cwd: scratchDir(cwd), env, encoding: 'utf-8', timeout, maxBuffer: Infinity });
}

// What compose itself needs of the machine, after its own words when it fails (CONTRACT, a compose stack).
const machineNeeds = (cwd: string): string => `; if that is no fault of the compose file, this machine needs a compose that reads ${scratchDir(cwd)} and the checkout (one installed as a snap reads nothing under /tmp), and podman its API socket: systemctl --user enable --now podman.socket, or DOCKER_HOST naming another`;

// A failed call's own words.
const saidBy = (r: SpawnSyncReturns<string>): string => r.stderr?.trim() || r.error?.message || '';

const frozenOf = (cwd: string): Resolved => JSON.parse(readFileSync(stackFile(cwd), 'utf-8')) as Resolved;

// The stack frozen: compose files put back, resolved, the pinned set put back, refused on an added file or an unsupported feature, written as stack.json.
export function prepareStack(cwd: string, spec: Compose, boxed: boolean, back: () => void): void {
  stopStack(cwd);
  if (boxed) writeFileSync(envFile(cwd), '');
  writeFileSync(pinnedFile(cwd), JSON.stringify(spec.files));
  back();
  const r = compose(cwd, ['--project-directory', cwd, ...spec.files.flatMap(f => ['-f', join(cwd, f)]), 'config', '--format', 'json']);
  if (r.status !== 0) throw new Error(`stack: compose config: ${saidBy(r)}${machineNeeds(cwd)}`);
  const resolved = JSON.parse(r.stdout) as Resolved;
  const pinned = pinnedSet(resolved, cwd, spec);
  writeFileSync(pinnedFile(cwd), JSON.stringify(pinned));
  back();
  const added = addedUnder(cwd, pinned);
  if (added.length) throw new Error(`${added.join(', ')} added under a path no step changes`);
  const problem = fileProblem(cwd, spec, resolved);
  if (problem) throw new Error(`stack: ${problem}`);
  // A `$` doubled: compose reads the file again, and would put a variable there.
  const own = Object.fromEntries(Object.entries(labelsOf(cwd)).map(([k, v]) => [k, v.replaceAll('$', '$$$$')]));
  writeFileSync(stackFile(cwd), JSON.stringify(freeze(resolved, stackName(cwd), boxed, own), null, 1));
}

// The listed services up from stack.json and healthy within `limit` ms, built or not; the binds checked first; a failure names the last log lines, podman's exit 0 when the limit ended it included.
export function upStack(cwd: string, services: string[], build: boolean, limit = build ? 600_000 : 120_000): void {
  const bad = bindProblem(frozenOf(cwd), cwd);
  if (bad) throw new Error(`stack: ${bad}`);
  const file = ['-f', stackFile(cwd)];
  const r = compose(cwd, [...file, 'up', '-d', '--wait', build ? '--build' : '--no-build', ...services], limit);
  if (r.status === 0 && !r.error) return;
  const logs = compose(cwd, [...file, 'logs', '--no-color', '--tail', '20']).stdout?.trim();
  throw new Error(`stack: ${services.join(', ')} did not come up${r.error ? ` within ${limit / 1000} s` : ''}:\n${(logs || saidBy(r)).split('\n').slice(-20).join('\n')}${logs || r.error ? '' : machineNeeds(cwd)}`);
}

// A judging run on a fresh stack, one at a time across processes: boxed, the frozen stack recreated with its volumes; else frozen and built anew from the checkout; then fn.
export function withStack<T>(w: Pick<Workflow, 'compose' | 'sandbox'>, cwd: string, fn: () => T): T {
  const spec = w.compose?.(cwd);
  if (!spec) return fn();
  const boxed = Boolean(w.sandbox?.(cwd));
  const release = acquire(cwd, 'stack');
  let later = false;
  try {
    if (boxed && !existsSync(stackFile(cwd))) throw new Error('the sandbox started without its stack: restart the session');
    if (boxed) compose(cwd, ['-f', stackFile(cwd), 'down', '-v']);
    else prepareStack(cwd, spec, false, () => undefined);
    upStack(cwd, spec.services, !boxed);
    const result = fn();
    if (result instanceof Promise) { later = true; return result.finally(release) as T; }
    return result;
  } finally {
    if (!later) release();
  }
}

// The stack down by its name alone (no file read), its network removed, its files forgotten; nothing there is no error.
export function stopStack(cwd: string): void {
  if (existsSync(stackFile(cwd))) {
    compose(cwd, ['down', '-v']);
    spawnSync(runtimeOf() as string, ['network', 'rm', stackName(cwd)], { stdio: 'ignore' });
  }
  for (const f of [stackFile(cwd), pinnedFile(cwd), envFile(cwd)]) rmSync(f, { force: true });
}
