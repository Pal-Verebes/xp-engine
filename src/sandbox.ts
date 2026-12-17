// The sandbox: one container per checkout from the workflow's image, behind the engine's proxy; agent code runs inside, engine verbs and git outside, never falling back to the host.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { totalmem } from 'node:os';
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from 'node:path';
import { BIN } from './claude-code.js';
import { harnessOf, harnesses, IN_SESSION, withoutLogin, type Harness, type Runner } from './harness.js';
import { units } from './workflow-check.js';
import { onPath, shell, shQuote } from './os.js';
import { harnessTexts, PROJECT_DIR } from './own-harness.js';
import { agentDir, alive, copiesDir, exportsDir, promptDir, sandboxDir, scratchDir, scratchPath, stackFile } from './scratch.js';
import { RELAY_ENV } from './relay.js';
import { prepareStack, stackName, stopStack, upStack } from './stack.js';
import { putBack } from './gate.js';
import { dropSessions, headOf, pendingHandout } from './artifacts.js';
import { handOut, headRepo, layTree, mirror, removeTree, workspaceDir } from './workspace.js';
import { check, outsideOf, WORK_DIR, type Check, type Sandbox, type Workflow } from './workflow.js';
import { keepFiles, take } from './take.js';

export const SANDBOX_DOWN = 'the sandbox is not running: run it again, from its session if it has one';
const NO_RUNTIME = 'no podman or docker on PATH';
export const BOX_DOWN = 'the box could not start';
// A box the runtime could not start, its words: the world's, never the step's, so the step halts at once; `rows`, the red rows its words hold, which the step line shortens one by one.
export class BoxDown extends Error { constructor(words: string, head = BOX_DOWN, readonly rows: string[] = []) { super(`${head}: ${words}`); this.name = 'BoxDown'; } }
export const isBoxDown = (e: unknown): e is BoxDown => e instanceof BoxDown;
export const BOX_LACKS = 'a command could not start';
const WAY_OUT = 'install one, or turn the sandbox off ("sandbox": false)';
const PORT = 3128;

// The engine's stock sandbox: its image named by the engine's version under `root`, built from `root`/sandbox.
export const stockSandbox = (root: string): Sandbox => ({
  image: `localhost/xp-engine-sandbox:${(JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8')) as { version: string }).version}`,
  build: join(root, 'sandbox'),
});

// A project's "sandbox" setting: absent is the stock sandbox (or the project's on it, from `cwd`'s HEAD); false or CI=true is none; anything else is refused.
export function sandboxSwitch(value: unknown, stock: Sandbox | undefined, cwd?: string): Sandbox | undefined {
  if (value !== undefined && value !== false) throw new Error('"sandbox": leave it out for the engine\'s sandbox, or false to turn it off');
  if (value === false || process.env.CI === 'true' || !stock) return undefined;
  return cwd ? projectSandbox(cwd, stock) : stock;
}

export const BOX_DIR = `${PROJECT_DIR}/sandbox`;
// A file of HEAD's .xp-engine/sandbox/, or undefined: never the working tree, which the relay fills with the agent's workspace.
const atHead = (cwd: string, path: string): string | undefined => {
  const r = spawnSync('git', ['show', `HEAD:${path}`], { cwd, encoding: 'utf-8' });
  return r.status === 0 ? r.stdout : undefined;
};

// A list file of HEAD's .xp-engine/sandbox/: one per line, blanks and `#` lines skipped; a line `why` finds wrong refused with its words.
function readList(cwd: string, name: string, why: (l: string) => string | undefined): string[] | undefined {
  const lines = atHead(cwd, `${BOX_DIR}/${name}`)?.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  const wrong = lines?.find(l => why(l));
  if (wrong) throw new Error(`${BOX_DIR}/${name}: "${wrong}" ${why(wrong)}`);
  return lines;
}

// A project path git ignores, never the tree, `.git` or the audit log: what the tree lacks, so nothing an agent writes there is judged without landing.
const ignoredPath = (cwd: string, path: string): boolean => {
  const p = posix.normalize(path).replace(/\/$/, '');
  return !isAbsolute(p) && p !== '.' && !p.startsWith('..') && !['.git', WORK_DIR].includes(p.split('/')[0]) && spawnSync('git', ['check-ignore', '--', p, `${p}/`], { cwd }).status === 0;
};

// Why a mounts line is refused, or undefined: a path outside works on one machine only.
const mountProblem = (cwd: string, line: string): string | undefined => {
  const p = posix.normalize(line);
  if (isAbsolute(p) || p === '..' || p.startsWith('../')) return 'is outside the project: a committed mount must work on every machine and in CI; put it in a project folder git ignores (e.g. .tools/) or install it in the Containerfile';
  return ignoredPath(cwd, line) ? undefined : 'is not a path in the project git ignores';
};

// The project's image on the stock one when HEAD has .xp-engine/sandbox/Containerfile, tagged by the stock image and the folder's tree; its hosts opened and its mounts mounted either way.
function projectSandbox(cwd: string, stock: Sandbox): Sandbox {
  const hostList = readList(cwd, 'hosts', l => /\s/.test(l) ? 'is not a host: one name, or host:<port> for your machine' : undefined);
  const mountList = readList(cwd, 'mounts', l => mountProblem(cwd, l));
  const lists = { ...(hostList ? { hosts: [...stock.hosts ?? [], ...hostList] } : {}), ...(mountList ? { mounts: [...stock.mounts ?? [], ...mountList] } : {}) };
  if (atHead(cwd, `${BOX_DIR}/Containerfile`) === undefined) return { ...stock, ...lists };
  const tree = spawnSync('git', ['rev-parse', `HEAD:${BOX_DIR}`], { cwd, encoding: 'utf-8' }).stdout.trim();
  const tag = createHash('sha256').update(`${stock.image}\n${tree}`).digest('hex').slice(0, 12);
  // The whole folder is the build's: a lock file copied from it is what the image was built from.
  const at = join(scratchDir(cwd), 'project-image', tag), build = join(at, BOX_DIR);
  if (!existsSync(join(build, 'Containerfile'))) { mkdirSync(at, { recursive: true }); layTree(cwd, 'HEAD', at, [BOX_DIR]); }
  return { image: `localhost/xp-engine-project:${tag}`, build, base: stock, ...lists };
}

// The tail of a failed build's output, for its row.
const tail = (text: string): string => text.trim().split('\n').slice(-15).join(' / ');

const imageThere = (runtime: string, image: string): boolean => spawnSync(runtime, ['image', 'inspect', image], { stdio: 'ignore' }).status === 0;
// What a person waits for or lacks before a workflow's first command in its box: thrown, no runtime; returned, an image to build.
export function boxNews(box: Sandbox | undefined): string[] {
  const runtime = runtimeOf();
  if (box && !runtime) throw new Error('its commands run in a container, and this computer has no podman or docker: install podman first');
  return box && !imageThere(runtime as string, box.image) ? ['the first step builds its container, which takes some minutes'] : [];
}

// A box's image, built from its `build` directory when missing (base first), never on a full disk: null, or why not; no `build`, nothing checked.
export function ensureImage(runtime: string, box: Sandbox, cwd: string): { built: boolean; error: string | null } {
  if (!box.build || imageThere(runtime, box.image)) return { built: false, error: null };
  const base = box.base ? ensureImage(runtime, box.base, cwd) : { error: null };
  const error = base.error ?? diskProblem(cwd);
  if (error) return { built: false, error };
  const args = box.base ? ['--build-arg', `BASE=${box.base.image}`, '-t', box.image, '-f', join(box.build, 'Containerfile'), box.build] : ['-t', box.image, box.build];
  // Both streams into one, as the runtime wrote them: the cause is in the last lines, in order.
  const r = spawnSync(shell(), ['-c', 'exec "$0" "$@" 2>&1', runtime, 'build', ...args], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf-8', maxBuffer: Infinity });
  const words = (r.stdout ?? r.error?.message ?? '').trim();
  return { built: true, error: r.status === 0 ? null : `${runtime} build of ${box.image} exited ${r.status}${words ? `: ${tail(words)}` : ''}` };
}

// Podman, else docker, as found on PATH.
export const runtimeOf = (): string | undefined => ['podman', 'docker'].find(onPath);

// Named after the checkout's scratch folder: one sandbox per checkout, whichever workflow runs it.
const boxName = (cwd: string): string => `sandbox-${basename(scratchPath(cwd)).replace(/[^\w.-]/g, '-')}`;
// The copy boxes alive, by the copy's directory: the container's name and the checkout's path it works at.
const copies = new Map<string, { name: string; at: string }>();
// A copy's directory is addressed to its copy box while one lives.
export const containerOf = (cwd: string): string => copies.get(cwd)?.name ?? boxName(cwd);
// Where an exec starts: the checkout's path for a copy box's own directory (or none given), else the directory asked for.
const workDir = (cwd: string, dir?: string): string => (dir === undefined || dir === cwd ? copies.get(cwd)?.at : undefined) ?? dir ?? cwd;
export const serverPidFile = (cwd: string): string => join(scratchDir(cwd), 'relay.pid');
// The box's home: a path inside the box only, its named volume's, never made on the host.
export const homeDir = (cwd: string): string => join(scratchPath(cwd), 'sandbox', 'home');
const homeVolume = (cwd: string): string => `${boxName(cwd)}-home`;
// Requests in `req/` (the box writes), answers in `res/` (read-only in the box): outside the writable subtree.
export const relayDir = (cwd: string): string => join(scratchDir(cwd), 'relay');
// Each box's forward sockets in a folder only that box mounts, read-only.
const forwardDir = (cwd: string, name: string): string => join(relayDir(cwd), 'fwd', name);
const proxyOf = (name: string): string => `${name}-proxy`;
// A folder each box has to itself (a tmpfs: no other box, no host path reaches it), for a workflow's per-box files the host takes out only through the runtime.
export const BOX_OWN = '/xp-engine-own';
const OWN_SIZE = '1g';
const outOf = (name: string): string => `${name}-out`;

// Egress proxy: CONNECT and plain HTTP for an allowed `name` (any port) or `name:port` only, else 403; a lookup that fails within 2 s asked again, one under way never cut (the resolver ends it), each address given 5 s, a connection not made answered 502 with the declared host and the error's code, every socket error handled first.
export const proxyScript = (port: number): string => `const http=require('node:http'),net=require('node:net'),dns=require('node:dns');const allow=new Set(process.argv.slice(1));const ok=(h,p)=>allow.has(h)||allow.has(h+':'+p);
const look=(h,o,cb,till=Date.now()+2000)=>dns.lookup(h,o,(e,...a)=>e&&Date.now()<till?setTimeout(()=>look(h,o,cb,till),200):cb(e,...a));const why=(h,e)=>'xp-engine proxy: '+h+': '+e.code;
http.createServer((q,r)=>{let u;try{u=new URL(q.url);}catch{r.writeHead(403);r.end();return;}const p=u.port||'80';if(u.protocol!=='http:'||!ok(u.hostname,p)){r.writeHead(403);r.end();return;}
const up=http.request({host:u.hostname,port:p,lookup:look,autoSelectFamilyAttemptTimeout:5000,method:q.method,path:u.pathname+u.search,headers:q.headers},s=>{r.writeHead(s.statusCode,s.headers);s.pipe(r);});up.on('error',e=>{if(r.headersSent){r.destroy();return;}r.writeHead(502,why(u.hostname,e));r.end();});q.pipe(up);})
.on('clientError',(e,sock)=>sock.destroy()).on('connect',(req,sock)=>{sock.on('error',()=>sock.destroy());const [host,port]=req.url.split(':');if(!ok(host,port||'443')){sock.end('HTTP/1.1 403 Forbidden\\r\\n\\r\\n');return;}
const no=e=>sock.bytesWritten?sock.destroy():sock.end('HTTP/1.1 502 '+why(host,e)+'\\r\\n\\r\\n');let up;try{up=net.connect({port:Number(port||443),host,lookup:look,autoSelectFamilyAttemptTimeout:5000},()=>{sock.write('HTTP/1.1 200 OK\\r\\n\\r\\n');up.pipe(sock);sock.pipe(up);});}catch(e){no(e);return;}up.on('error',no);sock.on('close',()=>up.destroy());}).listen(${port});`;
// Podman's name for the machine outside the box; docker is not served (untested): `host:<port>` passes through and opens nothing.
const MACHINE_HOST = 'host.containers.internal';
const machine = (runtime: string, hosts: string[]): string[] => runtime === 'podman' ? hosts.map(h => h.replace(/^host:/, `${MACHINE_HOST}:`)) : hosts;

// The human's ids inside, whatever USER a project's image names: podman maps them (and SELinux labels stay off the mounts), docker runs as them.
export const userFlags = (runtime: string): string[] => [...(runtime === 'podman' ? ['--userns=keep-id', '--security-opt', 'label=disable'] : []), '--user', `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`];

// The proxy, with no search domain (each doubles a silent name server's 10 s), on the outer network from its start (joined later it has no upstream DNS, on podman) and on the internal one, where the main and copy boxes reach it by its address.
export function proxyArgs(runtime: string, cwd: string, image: string, hosts: string[]): string[][] {
  const name = containerOf(cwd);
  const start = (network: string): string[] => ['run', '-d', '--name', proxyOf(name), ...labels(cwd), '--network', network, ...PATIENT, '--dns-search', '.', image, 'node', '-e', proxyScript(PORT), ...machine(runtime, hosts)];
  return runtime === 'podman' ? [start(`${outOf(name)},${name}`)] : [start(outOf(name)), ['network', 'connect', name, proxyOf(name)]];
}

// A mount whose real path stays in the project, outside its `.git`: a committed link never mounts a host folder.
const inProject = (cwd: string, m: string): boolean => {
  const root = realpathSync(cwd), real = realpathSync(m);
  const outside = (base: string): boolean => { const rel = relative(base, real); return rel.startsWith('..') || isAbsolute(rel); };
  return real !== root && !outside(root) && outside(join(root, '.git'));
};

// A declared mount's mode: a file read-only (podman overlays directories only), a directory an overlay the container drops on podman, read-only on docker.
const mountMode = (runtime: string, path: string): string => statSync(path).isFile() || runtime !== 'podman' ? 'ro' : 'O';

// Every box's /tmp an anonymous volume on disk, removed with its box (`--rm`, `rm -v`): an overlay root takes no project's own overlay mount there.
const TMP = ['-v', '/tmp'];

// The proxy, and a box beside a stack, ask for a name five times, a second each: podman's DNS loses lookups whenever any container starts or stops.
const PATIENT = ['--dns-option', 'timeout:1', '--dns-option', 'attempts:5'];

// The `-e` flags of an environment.
const envFlags = (env: Record<string, string> = {}): string[] => Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);

// The container: `--init`, no pids limit of its own; workspace at the checkout's path (rw) and at its own (ro, XP_TREE), a copy box's copy instead; declared mounts; home and exports rw; prompts, relay answers and plugin ro; harness credentials by name.
export function containerArgs(runtime: string, cwd: string, box: Sandbox, at: { plugin: string; proxy: string; copy?: string; slice?: string }): string[] {
  const main = containerOf(cwd);
  const name = at.copy ? `${main}-${basename(at.copy)}` : main;
  const proxy = `http://${at.proxy}:${PORT}`;
  const relay = relayDir(cwd);
  const stack = existsSync(stackFile(cwd)) ? Object.keys(JSON.parse(readFileSync(stackFile(cwd), 'utf-8')).services ?? {}) : [];
  const local = ['localhost', '127.0.0.1', ...stack].join(',');
  const env = { HOME: homeDir(cwd), [RELAY_ENV]: relay, HTTPS_PROXY: proxy, https_proxy: proxy, HTTP_PROXY: proxy, http_proxy: proxy, NO_PROXY: local, no_proxy: local, ...(runtime === 'podman' ? { XP_HOST: MACHINE_HOST } : {}), XP_TREE: at.copy ?? workspaceDir(cwd) };
  const mount = (dir: string, mode = ''): string[] => ['-v', `${dir}:${dir}${mode && `:${mode}`}`];
  const modeOf = (m: string): string => at.copy && runtime !== 'podman' && !statSync(m).isFile() ? 'rw' : mountMode(runtime, m);
  const mounts = (box.mounts ?? []).map(m => join(cwd, m)).filter(m => existsSync(m) && inProject(cwd, m));
  const forwarded = box.outside ? [] : harnesses().flatMap(forwardedOf);
  const networks = stack.length && runtime === 'podman' ? `${main},${stackName(cwd)}` : main;
  // The tree at the checkout's path with the head repository as `.git`, and at its own path (XP_TREE) with no submount; a copy has no `.git`.
  const work = at.copy ? ['-v', `${at.copy}:${cwd}`, ...mount(at.copy)] : ['-v', `${workspaceDir(cwd)}:${cwd}`, '-v', `${headRepo(cwd)}:${cwd}/.git:ro`, ...mount(workspaceDir(cwd), 'ro')];
  return ['run', '-d', '--name', name, ...labels(cwd), '--init', '--pids-limit', '-1', '--tmpfs', `${BOX_OWN}:rw,exec,mode=1777,size=${OWN_SIZE}`, ...TMP, ...(at.slice ? ['--cgroup-parent', at.slice] : []), ...userFlags(runtime), '--network', networks, ...(stack.length ? PATIENT : []),
    ...work, ...mounts.flatMap(m => mount(m, modeOf(m))), '-v', `${homeVolume(cwd)}:${homeDir(cwd)}`, ...mount(exportsDir(cwd)), ...mount(agentDir(cwd)),
    ...mount(promptDir(cwd), 'ro'), ...mount(join(relay, 'req')), ...mount(join(relay, 'res'), 'ro'), ...mount(forwardDir(cwd, name), 'ro'), ...mount(at.plugin, 'ro'),
    '-w', cwd, ...envFlags(env), ...forwarded.flatMap(n => ['-e', n]), box.image, 'sleep', 'infinity'];
}

// The project's slice written beside the plugin's path when it has one, returned.
function keepSlice(runtime: string, cwd: string): string {
  const slice = sliceOf(runtime, containerOf(cwd));
  if (slice) writeFileSync(sliceFile(cwd), slice);
  return slice;
}

// Mount points made in `root` as the human's (a directory or an empty file, as in the checkout), so the runtime does not create them root-owned.
export function makeMountPoints(cwd: string, root: string, mounts: string[] = []): void {
  for (const m of mounts.filter(m => existsSync(join(cwd, m)) && !existsSync(join(root, m)))) {
    // A link on the way to a point to make (a box may have left one), refused before anything follows it.
    const parts = m.split('/');
    const linked = parts.map((_, i) => join(root, ...parts.slice(0, i + 1))).find(p => lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink());
    if (linked) throw new Error(`${linked}: a link on the way to the mount point ${m}`);
    const file = statSync(join(cwd, m)).isFile();
    mkdirSync(file ? dirname(join(root, m)) : join(root, m), { recursive: true });
    if (file) writeFileSync(join(root, m), '');
  }
}

// The engine's own folder (vendored or not): the plugin a box its agents work outside of mounts, for its in-box clean.
export const ENGINE_ROOT = resolve(import.meta.dirname, '..');

// The plugin's path the sandbox was started with, kept beside it for the copy boxes.
const pluginFile = (cwd: string): string => join(sandboxDir(cwd), 'plugin');
// The hosts a box's proxy opens: the harnesses' and the box's.
const hostsOf = (box: Sandbox): string[] => [...harnesses().flatMap(h => h.sandbox.hosts), ...(box.hosts ?? [])];
// The inputs a box is made from, kept beside it at its start.
const inputsFile = (cwd: string): string => join(sandboxDir(cwd), 'inputs');
const inputsOf = (box: Sandbox): Record<string, unknown> => ({ hosts: hostsOf(box), mounts: box.mounts ?? [], image: box.image, outside: Boolean(box.outside) });
// The running box's recorded inputs; none when absent or unreadable (an older engine's box).
function recorded(cwd: string): Record<string, unknown> | undefined {
  try { const r: unknown = JSON.parse(readFileSync(inputsFile(cwd), 'utf-8')); return r && typeof r === 'object' ? r as Record<string, unknown> : undefined; } catch { return undefined; }
}
// The running box's inputs that differ from what the workflow declares now, and whether the engine owns it (`outside`, no session inside).
export function staleInputs(w: Workflow, cwd: string): { changed: string[]; own: boolean } {
  const box = w.sandbox?.(cwd), was = recorded(cwd);
  if (!box || !was) return { changed: [], own: false };
  const now = inputsOf(box);
  return { changed: Object.keys(now).filter(k => JSON.stringify(was[k]) !== JSON.stringify(now[k])), own: was.outside === true };
}
// The halt on a box whose inputs changed since its start, else none.
export function staleBox(w: Workflow, cwd: string): string | undefined {
  const { changed } = staleInputs(w, cwd);
  return changed.length ? `the box was started before its ${changed.join(', ')} changed: it still runs the old ones; start a new box: exit the session and open it again (or run again, headless)` : undefined;
}
// The host's marker that the checkout's box was started: its agents' code and verbs are the box's.
export const boxed = (cwd: string): boolean => existsSync(join(scratchPath(cwd), 'sandbox', 'plugin'));

// The slice's name when the project has one, kept beside the plugin's path for the copy boxes.
const sliceFile = (cwd: string): string => join(sandboxDir(cwd), 'slice');

// The parent slice every project's slice nests under: no swap, no throttle (an older release's cleared), and past the memory less 1 GB the kernel kills the process inside it with the most memory.
const PARENT = 'xp_sandbox.slice';
const capParent = (): void => { spawnSync('systemctl', ['--user', 'set-property', '--runtime', PARENT, 'MemoryHigh=infinity', `MemoryMax=${totalmem() - 1024 ** 3}`, 'MemorySwapMax=0']); };

// One slice per project under the capped parent, systemd cgroup manager only; the parent's cap set on every call.
export function sliceOf(runtime: string, main: string): string {
  if (runtime !== 'podman') return '';
  const manager = spawnSync(runtime, ['info', '--format', '{{.Host.CgroupManager}}'], { encoding: 'utf-8' }).stdout?.trim();
  if (manager !== 'systemd') return '';
  capParent();
  return `xp_sandbox-${main.replace(/-/g, '_')}.slice`;
}

// `fn` with `dir` served by its own copy box, built like the box on the running box's own image, removed after whatever `fn` did.
export async function withCopyBox<T>(cwd: string, box: Sandbox, dir: string, fn: () => Promise<T>): Promise<T> {
  const done = startCopyBox(cwd, box, dir);
  try { return await fn(); } finally { done(); }
}

// A copy box for `dir` started; its removal returned.
function startCopyBox(cwd: string, box: Sandbox, dir: string): () => void {
  const runtime = runtimeOf();
  if (!runtime) throw new Error(`${NO_RUNTIME}: ${WAY_OUT}`);
  if (!existsSync(pluginFile(cwd))) throw new Error('the sandbox is not running: start it first');
  const image = spawnSync(runtime, ['inspect', '--format', '{{.Config.Image}}', containerOf(cwd)], { encoding: 'utf-8' }).stdout?.trim() || box.image;
  const proxy = proxyAddress(runtime, containerOf(cwd));
  if (!proxy) throw new BoxDown(`${runtime}: the proxy of ${containerOf(cwd)} has no address`);
  const args = containerArgs(runtime, cwd, { ...box, image }, { plugin: readFileSync(pluginFile(cwd), 'utf-8'), proxy, copy: dir, slice: existsSync(sliceFile(cwd)) ? readFileSync(sliceFile(cwd), 'utf-8') : undefined });
  const name = args[3];
  makeMountPoints(cwd, dir, box.mounts);
  mkdirSync(forwardDir(cwd, name), { recursive: true });
  spawnSync(runtime, ['rm', '-f', '-v', name], { stdio: 'ignore' });
  const r = spawnSync(runtime, args, { encoding: 'utf-8' });
  if (r.status !== 0) throw new BoxDown(`${runtime} run: ${r.stderr?.trim() || r.error?.message}`);
  copies.set(dir, { name, at: cwd });
  if (existsSync(stackFile(cwd))) for (const call of dockerJoin(runtime, name, stackName(cwd))) spawnSync(runtime, call, { stdio: 'ignore' });
  return () => {
    copies.delete(dir);
    spawnSync(runtime, ['rm', '-f', '-v', name], { stdio: 'ignore' });
    removeTree(forwardDir(cwd, name));
  };
}

// Each runtime call in turn; one that fails removes what the others made and throws the runtime's words.
function create(runtime: string, cwd: string, calls: string[][]): void {
  for (const args of calls) {
    const r = spawnSync(runtime, args, { encoding: 'utf-8' });
    if (r.status !== 0) { stopSandbox(cwd); throw new Error(`${runtime} ${args.slice(0, 2).join(' ')}: ${r.stderr?.trim() || r.error?.message}`); }
  }
}

// A harness's credential variables set (non-empty) here: forwarded by name into the box.
const forwardedOf = (h: Harness): string[] => (h.sandbox.env).filter(n => process.env[n]);
// The box's logins kept beside its home between boxes (a folder no box mounts), taken out at each stop through the runtime.
const keptDir = (cwd: string): string => join(sandboxDir(cwd), 'logins');
// A lend of the kept logins to a check's throwaway: the lender's pid, the folder they went to, the files.
const lentFile = (cwd: string): string => join(sandboxDir(cwd), 'lent.json');
type Lent = { pid: number; to: string; files: string[] };
const lentOf = (cwd: string): Lent | undefined => { try { return JSON.parse(readFileSync(lentFile(cwd), 'utf-8')) as Lent; } catch { return undefined; } };

// Login files moved (never copied) between two kept-logins folders, so a refreshed token comes back; those that would not move.
function moveLogins(from: string, to: string, files: string[]): string[] {
  return files.filter(f => existsSync(join(from, f))).filter(f => {
    try { mkdirSync(dirname(join(to, f)), { recursive: true }); renameSync(join(from, f), join(to, f)); return false; } catch { return true; }
  });
}

// The checkout's kept logins lent to a throwaway checkout's, the lend recorded first (never over a live lender's: one holder at a time, thrown), so a lender killed before its give-back loses none.
export function lendLogins(cwd: string, dir: string, files: string[]): void {
  // A dead lender's lend given back first; a live one's record stays, and this lend is refused; a dead one's that would not move back is named for the human.
  loginsDir(cwd);
  try { writeFileSync(lentFile(cwd), JSON.stringify({ pid: process.pid, to: keptDir(dir), files }), { flag: 'wx' }); } catch {
    const lent = lentOf(cwd);
    if (lent && !alive(lent.pid)) throw new Error(`a check-harness that died lent ${lent.files.map(f => join(lent.to, f)).join(', ')}, which would not move back: move it into ${keptDir(cwd)}, then remove ${lentFile(cwd)}`);
    throw new Error('another check-harness has the login lent: one holder at a time');
  }
  moveLogins(keptDir(cwd), keptDir(dir), files);
}

// The lent logins moved back, the record dropped once all came; those that would not move.
export function giveBackLogins(cwd: string): string[] {
  const lent = lentOf(cwd);
  if (!lent) return [];
  const kept = moveLogins(lent.to, keptDir(cwd), lent.files);
  if (!kept.length) rmSync(lentFile(cwd), { force: true });
  return kept.map(f => join(lent.to, f));
}

// The kept logins' folder; a lend whose lender is gone (killed: its give-back never ran) is given back first.
export function loginsDir(cwd: string): string {
  const lent = lentOf(cwd);
  if (lent && !alive(lent.pid)) giveBackLogins(cwd);
  return keptDir(cwd);
}

// A login file holds at most this: the largest kept is about 500 bytes.
const LOGIN_CAP = 64 * 1024;
// One login file of the running box, taken through the runtime: its bytes; empty for none, a link or a folder; `cut` over the cap; undefined when the runtime answered with an error.
function loginIn(cwd: string, f: string): { data?: Buffer; cut?: string } | undefined {
  const t = take(runtimeOf() as string, containerOf(cwd), join(homeDir(cwd), f), LOGIN_CAP);
  return t.failed ? undefined : { data: t.cut ? undefined : t.files.find(([n]) => n === basename(f))?.[1] ?? undefined, cut: t.cut };
}

// Where a harness's login is: in the running box (a non-empty regular file), else kept at the last stop, else nowhere.
function loginAt(h: Harness, cwd: string): string {
  const files = h.sandbox.login;
  if (files.length && sandboxUp(cwd) && files.some(f => loginIn(cwd, f)?.data?.length)) return 'inside the running sandbox';
  return files.some(f => existsSync(join(loginsDir(cwd), f))) ? 'inside the sandbox (kept at the last stop)' : '';
}

// Each harness's own login files kept beside the home, to put in the fresh one.
const keptLogins = (cwd: string): [string, Buffer][] => harnesses().flatMap(h => h.sandbox.login).filter(f => existsSync(join(loginsDir(cwd), f))).map(f => [f, readFileSync(join(loginsDir(cwd), f))]);

// One harness's login row: the variables named (never their values; an API key named is what bills), else the kept login, else how to log in.
function loginRow(h: Harness, cwd: string): Check {
  const set = forwardedOf(h);
  if (set.length) return check('login', null, `${h.name}: ${[...set].sort().join(', ')} set`);
  const at = loginAt(h, cwd);
  if (at) return check('login', null, `${h.name}: logged in ${at}`);
  const ways = [
    ...(h.sandbox.env.length ? [`set ${[...h.sandbox.env].sort().join(' or ')} in the terminal you start from`] : []),
    ...(h.sandbox.login.length ? [`log in once inside the sandbox with ${h.name}'s own login, one that shows a code or takes a key (the shell verb opens it; kept for this project)`] : []),
  ];
  return check('login', `no login for ${h.name}: ${ways.join(', or ')}`);
}

// Login rows: one per distinct harness with a login among the agent units (or `only`); none when the sandbox is off or outside; an unknown harness throws.
export function loginChecks(w: Workflow, cwd: string, only?: { harness?: string }): Check[] {
  if (!w.sandbox?.(cwd) || outsideOf(w, cwd)) return [];
  const named = only ? [only.harness] : units(w).filter(u => u.unit.agent).map(u => u.unit.harness);
  const used = [...new Map(named.map(n => harnessOf(n)).map(h => [h.name, h])).values()];
  return used.filter(h => h.sandbox.env.length || h.sandbox.login.length).map(h => loginRow(h, cwd));
}

// Start the sandbox fresh: stale boxes removed, relay emptied, workspace filled, then networks, proxy, container; a new home seeded per harness, logins kept.
export function startSandbox(w: Workflow, cwd: string, plugin: string): void {
  const box = w.sandbox?.(cwd);
  if (!box) throw new Error('the workflow declares no sandbox');
  const runtime = runtimeOf();
  if (!runtime) throw new Error(`${NO_RUNTIME}: ${WAY_OUT}`);
  // The old box stopped first, and every box whose checkout is gone (a crashed or abandoned drive's repo removed): homes and exports freed before the disk is measured for a build.
  stopSandbox(cwd);
  sweepOrphans(runtime);
  const image = ensureImage(runtime, box, cwd);
  if (image.error) throw new Error(image.error);
  removeTree(relayDir(cwd));
  for (const dir of [join(relayDir(cwd), 'req'), join(relayDir(cwd), 'res'), forwardDir(cwd, containerOf(cwd)), workspaceDir(cwd)]) mkdirSync(dir, { recursive: true });
  const seed = seedHome(cwd);
  // A fresh home holds no session: the ids kept for agents working in it name nothing now (agents outside keep theirs, in the human's home).
  if (!outsideOf(w, cwd)) dropSessions(cwd);
  // Nothing handed out at HEAD: the workspace is the checkout's tree (a mirror's too, for the doctor), so a gate or a verb inside runs what the checkout holds; a pending hand-out's is the agent's work. Before the container: a mount's missing parents would be the runtime's.
  if (pendingHandout(cwd)?.head !== headOf(cwd)) { handOut(w, cwd); mirror(w, cwd); }
  // The project's stack frozen from the human's files before the box, joined on its own internal network, built after it.
  const spec = w.compose?.(cwd);
  if (spec) prepareStack(cwd, spec, true, () => { putBack(w, cwd); });
  makeMountPoints(cwd, workspaceDir(cwd), box.mounts);
  create(runtime, cwd, proxyCalls(runtime, cwd, box));
  // The proxy by address, not name: aardvark-dns drops answers while containers start or stop.
  const proxy = proxyAddress(runtime, containerOf(cwd));
  if (!proxy) { stopSandbox(cwd); removeTree(seed); throw new Error(`${runtime}: the proxy of ${containerOf(cwd)} has no address`); }
  create(runtime, cwd, [...boxCalls(runtime, cwd, box, { plugin, proxy, slice: keepSlice(runtime, cwd) }), ['cp', `${seed}/.`, `${containerOf(cwd)}:${homeDir(cwd)}`]]);
  removeTree(seed);
  // Written once the box exists: a stop that finds it and no box knows the box went without one.
  writeFileSync(pluginFile(cwd), plugin);
  writeFileSync(inputsFile(cwd), JSON.stringify(inputsOf(box)));
  keepClean(cwd, plugin);
  if (spec) try { upStack(cwd, spec.services, true); } catch (error) { stopSandbox(cwd); throw error; }
}

// The home's seed in a fresh host folder no box mounts: every harness's, then the kept logins, so a harness's seed never replaces the box's own login.
function seedHome(cwd: string): string {
  const seed = join(sandboxDir(cwd), 'seed');
  removeTree(seed);
  mkdirSync(seed);
  for (const h of harnesses()) h.sandbox.home(seed, cwd);
  for (const [file, text] of keptLogins(cwd)) { mkdirSync(dirname(join(seed, file)), { recursive: true }); writeFileSync(join(seed, file), text, { mode: 0o600 }); }
  return seed;
}

// The box's first calls in order: networks (a frozen stack's too), home volume, proxy; each labelled for the sweep.
function proxyCalls(runtime: string, cwd: string, box: Sandbox): string[][] {
  const name = containerOf(cwd);
  const stack = existsSync(stackFile(cwd)) ? [['network', 'create', '--internal', ...labels(cwd), stackName(cwd)]] : [];
  return [['network', 'create', '--internal', ...labels(cwd), name], ['network', 'create', ...labels(cwd), outOf(name)], ...stack, ['volume', 'create', ...labels(cwd), homeVolume(cwd)], ...proxyArgs(runtime, cwd, box.image, hostsOf(box))];
}

// Then the container and docker's join of the stack.
const boxCalls = (runtime: string, cwd: string, box: Sandbox, at: { plugin: string; proxy: string; slice: string }): string[][] =>
  [containerArgs(runtime, cwd, box, at), ...(existsSync(stackFile(cwd)) ? dockerJoin(runtime, containerOf(cwd), stackName(cwd)) : [])];

// A box's proxy's address on the box's internal network, as the runtime gives it; none when it has none.
const proxyAddress = (runtime: string, name: string): string | undefined =>
  spawnSync(runtime, ['inspect', '-f', `{{(index .NetworkSettings.Networks "${name}").IPAddress}}`, proxyOf(name)], { encoding: 'utf-8' }).stdout?.trim() || undefined;

// Docker's box joins the stack's network after its start (podman's starts on both).
export const dockerJoin = (runtime: string, name: string, stack: string): string[][] => runtime === 'docker' ? [['network', 'connect', stack, name]] : [];

// The exports and the copies a killed run left emptied once no container holds them; a failure is one stderr line, never a throw.
function sweepExports(cwd: string): void {
  for (const dir of ['exports', 'copies'].map(d => join(scratchPath(cwd), 'sandbox', d))) {
    try { removeTree(dir); } catch (e) { process.stderr.write(`stopSandbox: ${basename(dir)} left: ${(e as Error).message}\n`); }
  }
}

// Each harness's login files taken out into a fresh kept-logins folder; a file that fails to come out keeps the old one; a link, folder, empty or oversized file is none.
function stashLogins(cwd: string): void {
  const into = loginsDir(cwd), next = `${into}.new`;
  rmSync(next, { recursive: true, force: true });
  for (const f of harnesses().flatMap(h => h.sandbox.login)) {
    const got = loginIn(cwd, f);
    if (got?.cut) process.stderr.write(`stopSandbox: the box's ${f} is over ${LOGIN_CAP / 1024} KB: not kept; log in again inside the sandbox\n`);
    const data = got ? got.data : existsSync(join(into, f)) ? readFileSync(join(into, f)) : undefined;
    if (data?.length) keepFiles(next, [[f, data]]);
  }
  rmSync(into, { recursive: true, force: true });
  if (existsSync(next)) renameSync(next, into);
}

// The home volume removed with its box; transcripts that did not come out, and a box gone without a stop's logins, said lost once.
function dropHome(runtime: string, cwd: string, at: { crashed: boolean; out: boolean }): void {
  if (!at.out) process.stderr.write('stopSandbox: the box\'s transcripts did not come out: they are dropped with its home\n');
  spawnSync(runtime, ['volume', 'rm', '-f', homeVolume(cwd)], { stdio: 'ignore' });
  if (at.crashed) {
    rmSync(loginsDir(cwd), { recursive: true, force: true });
    process.stderr.write('stopSandbox: the box was gone without a stop: its home is dropped, transcripts and logins with it; log in again inside the sandbox\n');
  }
}

// The box's transcripts and logins taken out before it goes, whether the transcripts came out returned; a box stopped without a stop (a reboot) started again, so its clean runs inside it.
function drain(runtime: string, cwd: string, name: string): boolean {
  if (!sandboxUp(cwd)) spawnSync(runtime, ['start', name], { stdio: 'ignore' });
  const out = sandboxUp(cwd) && clearTranscripts(cwd, 'stop', true);
  stashLogins(cwd);
  return out;
}

// Stop: transcripts and logins taken out first, then relay, container, proxy, copy boxes, networks and stack removed, exports emptied, home removed; missing is fine.
export function stopSandbox(cwd: string): void {
  const pidFile = serverPidFile(cwd);
  // The server lives only while its box runs (it ends itself when the box goes): with none running, the pid may be another process's by now.
  if (existsSync(pidFile) && sandboxUp(cwd)) try { process.kill(Number(readFileSync(pidFile, 'utf-8'))); } catch { /* already gone */ }
  rmSync(pidFile, { force: true });
  const runtime = runtimeOf();
  const name = containerOf(cwd);
  const handed = existsSync(pluginFile(cwd));
  const exists = !!runtime && spawnSync(runtime, ['inspect', name], { stdio: 'ignore' }).status === 0;
  const out = !exists || drain(runtime as string, cwd, name);
  rmSync(pluginFile(cwd), { force: true });
  rmSync(sliceFile(cwd), { force: true });
  rmSync(inputsFile(cwd), { force: true });
  if (!runtime) return;
  removeBox(runtime, name);
  sweepExports(cwd);
  dropHome(runtime, cwd, { crashed: handed && !exists, out });
  stopStack(cwd);
}

// The box, its proxy, the copy boxes a killed run left (their names are unique, they hold the networks) and the networks removed.
function removeBox(runtime: string, name: string): void {
  spawnSync(runtime, ['rm', '-f', '-v', ...(runtime === 'podman' ? ['-t', '0'] : []), name, proxyOf(name)], { stdio: 'ignore' });
  const left = spawnSync(runtime, ['ps', '-aq', '--filter', `name=^${name}-`], { encoding: 'utf-8' }).stdout?.split('\n').filter(Boolean) ?? [];
  if (left.length) spawnSync(runtime, ['rm', '-f', '-v', ...left], { stdio: 'ignore' });
  spawnSync(runtime, ['network', 'rm', name, outOf(name)], { stdio: 'ignore' });
}

// Every container, network and volume of a box carries its checkout's path and its owner.
const LABELS = 'xp-engine';
const uid = (): string => String(process.getuid?.() ?? '');
// This user and mount namespace: a checkout another namespace sees (toolbox's private /tmp) is never judged gone from here.
const owner = (): string => `${uid()}:${existsSync('/proc/self/ns/mnt') ? readlinkSync('/proc/self/ns/mnt') : ''}`;
export const labelsOf = (cwd: string): Record<string, string> => ({ [`${LABELS}.checkout`]: cwd, [`${LABELS}.owner`]: owner() });
const labels = (cwd: string): string[] => Object.entries(labelsOf(cwd)).flatMap(([k, v]) => ['--label', `${k}=${v}`]);
// Each kind's listing, its inspection, where its id and its labels sit (as JSON: a path may hold a newline), and its removal; containers first, for they hold the rest.
const KINDS: [string[], string[], string, string[]][] = [
  [['ps', '-aq'], ['inspect'], '{{.Id}} {{json (index .Config.Labels', ['rm', '-f', '-v', '-t', '0']],
  [['network', 'ls', '-q'], ['network', 'inspect'], '{{.ID}} {{json (index .Labels', ['network', 'rm']],
  [['volume', 'ls', '-q'], ['volume', 'inspect'], '{{.Name}} {{json (index .Labels', ['volume', 'rm', '-f']],
];
// Remove every part this owner's labels name whose checkout is gone (a box, proxy, network, home, or a stack's service or volume), by its own id; a label that reads back to no path keeps its part; rootless podman only (a shared runtime holds other users' boxes).
function sweepOrphans(runtime: string): void {
  if (runtime !== 'podman' || !uid() || uid() === '0') return;
  for (const kind of KINDS) {
    let failed = sweepKind(runtime, kind);
    for (let again = 2; failed && again > 0; again--) failed = sweepKind(runtime, kind);
    if (failed) process.stderr.write(`${runtime} ${kind[0][0]}: what gone checkouts left is not swept: ${failed}\n`);
  }
}
// One kind swept by what its listing and its inspection name; the words of one that failed, as podman's does, naming none, when another process removes a part meanwhile.
function sweepKind(runtime: string, [ls, inspect, at, rm]: typeof KINDS[number]): string {
  let failed = '';
  const lines = (args: string[]): string[] => {
    const r = spawnSync(runtime, args, { encoding: 'utf-8' });
    if (r.status !== 0) failed = r.stderr?.trim() || `exit ${r.status}`;
    return r.stdout?.split('\n').filter(Boolean) ?? [];
  };
  const ids = lines([...ls, '--filter', `label=${LABELS}.owner=${owner()}`]);
  const parts = ids.length ? lines([...inspect, '--format', `${at} "${LABELS}.checkout")}}`, ...ids]).map(l => /^(\S+) ("\/[^\ufffd]*")$/.exec(l)) : [];
  const gone = parts.filter(p => p && !existsSync(JSON.parse(p[2]) as string)).map(p => p![1]);
  if (gone.length) spawnSync(runtime, [...rm, ...gone], { stdio: 'ignore' });
  return failed;
}

// The runtime's word on the container, never a file the agent could write.
export function sandboxUp(cwd: string): boolean {
  const runtime = runtimeOf();
  return Boolean(runtime) && spawnSync(runtime as string, ['inspect', '--format', '{{.State.Running}}', containerOf(cwd)], { encoding: 'utf-8' }).stdout?.trim() === 'true';
}

// `dir`: where inside, the checkout's path (the workspace) by default, else a directory under the sandbox's subtree (an export).
export interface RunOpts { input?: string; env?: Record<string, string>; timeoutMs?: number; dir?: string; maxBuffer?: number }

// The engine process a box command runs for, in the command's environment and its children's: a killed exec leaves them running.
const RUN_ENV = 'XP_ENGINE_PID';
// What an ended engine process left running in the box killed.
export function endCommands(cwd: string, pid: number): void {
  if (boxed(cwd)) run(cwd, ['sh', '-c', `for p in /proc/[0-9]*; do { tr '\\0' '\\n' < $p/environ; } 2>/dev/null | grep -qx ${RUN_ENV}=${pid} && kill -9 \${p#/proc/}; done; true`]);
}

// A command inside at the checkout's path (the workspace there), the relay off for it; Claude Code headless refused from a session, as on the host. A time bound is kept inside (`timeout`, exit 124): a killed exec leaves its command running there.
export function run(cwd: string, argv: string[], opts: RunOpts = {}): { code: number; stdout?: string; stderr: string; timedOut?: boolean } {
  if (process.env.CLAUDECODE && argv[0] === BIN) return { code: 1, stderr: IN_SESSION };
  const runtime = runtimeOf();
  if (!runtime) return { code: 127, stderr: NO_RUNTIME };
  const env = envFlags(opts.env);
  const bound = opts.timeoutMs ? ['timeout', '-k', '5', String(Math.ceil(opts.timeoutMs / 1000))] : [];
  const r = spawnSync(runtime, ['exec', '-i', '-w', workDir(cwd, opts.dir), '-e', `${RELAY_ENV}=`, '-e', `${RUN_ENV}=${process.pid}`, ...env, containerOf(cwd), ...bound, ...argv], { input: opts.input ?? '', encoding: 'utf-8', maxBuffer: opts.maxBuffer ?? Infinity, timeout: opts.timeoutMs && opts.timeoutMs + 30_000 });
  return r.error ? { code: 127, stderr: r.error.message, timedOut: (r.error as NodeJS.ErrnoException).code === 'ETIMEDOUT' } : { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
}

// A gate's project command: in the checkout's box when one was started (not running throws), in a copy box for an exported `dir`, on the host when the sandbox is off.
export function projectRun(cwd: string, command: string, opts: { timeoutMs?: number; dir?: string } = {}): { code: number; stdout?: string; stderr: string } {
  const inBox = boxed(cwd);
  const at = (c: string): ReturnType<typeof run> => inBox ? boxRun(cwd, c, opts) : hostRun(cwd, c, opts);
  const r = at(command);
  mustStart(command, r, name => at(`command -v '${name}'`).code === 0, inBox);
  return r;
}

// A first word the box or the machine lacks: the world's, so the step halts as on a box down; a command's own 127 stays its exit, and only a bare name (no path, assignment or quote) not found halts.
export function mustStart(command: string, r: { code: number; stderr: string; timedOut?: boolean }, found: (name: string) => boolean, inBox: boolean): void {
  const first = command.trim().split(/\s+/)[0];
  if (r.code !== 127 || r.timedOut || !/^[\w.+-]+$/.test(first) || found(first)) return;
  throw new BoxDown(`${command}: exit 127: ${r.stderr.trim().split('\n').at(-1)}; ${inBox ? `the box lacks it: ${BOX_DIR}/Containerfile` : 'this machine lacks it'}`, BOX_LACKS);
}

// The command in the checkout's box, or its copy's.
function boxRun(cwd: string, command: string, opts: { timeoutMs?: number; dir?: string }): ReturnType<typeof run> {
  if (!sandboxUp(cwd)) throw new BoxDown(SANDBOX_DOWN);
  // A copy's directory is its copy box's, at the checkout's path (never the agent's box, which cannot reach the copies).
  if (opts.dir && copies.has(opts.dir)) return run(opts.dir, ['sh', '-c', command], { timeoutMs: opts.timeoutMs });
  if (opts.dir && !relative(copiesDir(cwd), opts.dir).startsWith('..')) throw new Error('a copy\'s command runs in its copy box: call it inside withCopyBox');
  return run(cwd, ['sh', '-c', command], opts);
}

// The command on the host, a time-out as 124.
function hostRun(cwd: string, command: string, opts: { timeoutMs?: number; dir?: string }): ReturnType<typeof run> {
  const r = spawnSync(command, { cwd: opts.dir ?? cwd, env: withoutLogin(), shell: shell(), encoding: 'utf-8', maxBuffer: Infinity, timeout: opts.timeoutMs });
  return { code: r.error && (r.error as NodeJS.ErrnoException).code === 'ETIMEDOUT' ? 124 : r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
}

// The headless dispatcher's runner in a sandbox.
export const sandboxRunner: Runner = (argv, cwd) => run(cwd, argv);

// The plugin's in-box clean: a vendored engine's, else the plugin's own (the engine).
const pluginClean = (plugin: string): string => {
  const vendored = join(plugin, 'vendor', 'engine', 'dist', 'box-clean.js');
  return existsSync(vendored) ? vendored : join(plugin, 'dist', 'box-clean.js');
};
// The clean's copy in the read-only prompts mount, taken at the start: a plugin folder rebuilt under the box cannot remove it.
const boxClean = (cwd: string): string => join(promptDir(cwd), 'clean', 'box-clean.js');
// The clean's folder copied at the start, its modules with it.
function keepClean(cwd: string, plugin: string): void {
  const clean = pluginClean(plugin);
  rmSync(dirname(boxClean(cwd)), { recursive: true, force: true });
  if (existsSync(clean)) cpSync(dirname(realpathSync(clean)), dirname(boxClean(cwd)), { recursive: true, filter: f => !f.endsWith('.d.ts') });
}

// Most a land or stop takes out of the box.
const LAND_CAP = 64 * 1024 ** 2;
// The in-box clean's time and output: a clean takes under a second and prints a line per failing harness.
const CLEAN_MS = 10_000, CLEAN_OUT = 64 * 1024;

// At a land or stop: each harness's in-box clean fills a stage, its files taken out (capped) into the scratch under the land's name and UTC time; a failure is one stderr line and false.
export function clearTranscripts(cwd: string, land: string, stopped = false): boolean {
  const keep = join(scratchDir(cwd), 'transcripts', `${land}-${new Date().toISOString().replace(/[-:]|\.\d+/g, '')}`);
  const stage = join(homeDir(cwd), '.xp-engine-keep');
  const r = run(cwd, ['node', boxClean(cwd), homeDir(cwd), stage, ...(stopped ? ['1'] : [])], { input: JSON.stringify(harnessTexts(cwd)), timeoutMs: CLEAN_MS, maxBuffer: CLEAN_OUT });
  // The exec itself held past its time (the in-box `timeout` stopped too): the box holds the clean, killed; its next start or stop starts it afresh.
  if (r.timedOut) {
    spawnSync(runtimeOf() as string, ['kill', containerOf(cwd)], { stdio: 'ignore' });
    process.stderr.write(`clean: the box held its clean past ${CLEAN_MS / 1000} s: the box is killed, its transcripts not taken out\n`);
    return false;
  }
  if (r.stderr.trim()) process.stderr.write(`clean: ${r.stderr.trim()}\n`);
  if (r.code !== 0) process.stderr.write(`clean: the box's clean exited ${r.code}: its transcripts not taken out\n`);
  const { files, cut, failed } = take(runtimeOf() as string, containerOf(cwd), `${stage}/.`, LAND_CAP);
  // The stage left in the home when the runtime could not hand it out.
  if (failed) return false;
  keepFiles(keep, files);
  if (cut) process.stderr.write(`clean: the transcripts were cut at ${cut}: the whole files before the cut are kept in ${keep}\n`);
  run(cwd, ['rm', '-rf', stage], { timeoutMs: CLEAN_MS, maxBuffer: CLEAN_OUT });
  return r.code === 0;
}

// A long-lived process in the box, run by its own shell; its leader's pid is stdout's first line, stdin stays open (closing it ends the exec), stderr is the caller's.
export function spawnIn(cwd: string, command: string, opts: { env?: Record<string, string>; dir?: string } = {}): { child: ChildProcess; pid: Promise<number> } {
  const flags = envFlags(opts.env);
  const child = spawn(runtimeOf() as string, ['exec', '-i', '-w', workDir(cwd, opts.dir), '-e', `${RELAY_ENV}=`, ...flags, containerOf(cwd), 'sh', '-c', `echo $$; exec sh -c ${shQuote([command])}`], { stdio: ['pipe', 'pipe', 'pipe'] });
  const pid = new Promise<number>((resolve, reject) => {
    let head = '';
    const read = (d: Buffer): void => {
      head += d.toString();
      if (!head.includes('\n')) return;
      child.stdout!.off('data', read);
      child.stdout!.resume();
      resolve(Number(head.split('\n')[0]));
    };
    child.stdout!.on('data', read);
    child.on('close', code => reject(new Error(`exited ${code} before it started`)));
  });
  pid.catch(() => undefined);
  return { child, pid };
}

// Its group and every descendant signalled inside, the descendants kept in /tmp/.tree-<pid> for a later call once the leader is gone.
export const killIn = (cwd: string, pid: number, signal: 'INT' | 'KILL'): void => {
  const f = `/tmp/.tree-${pid}`;
  const script = `kids() { for c in $(cat /proc/$1/task/*/children 2>/dev/null); do echo $c; kids $c; done; }; if [ -d /proc/${pid} ]; then all=$(kids ${pid}); echo $all > ${f}; kill -${signal} -${pid}; else all=$(cat ${f} 2>/dev/null); fi; for p in $all; do kill -${signal} $p; done; ${signal === 'KILL' ? `rm -f ${f}; ` : ''}:`;
  run(cwd, ['sh', '-c', script]);
};

// In-box relay, one per forward: each stdin line dials the host socket and the target port and pipes them; a side idle 2 s after FIN is cut; exits when stdin ends.
const PIPE = (port: number, dir: string, name: string): string => `const net=require('node:net');process.chdir(${JSON.stringify(dir)});require('node:readline').createInterface({input:process.stdin}).on('line',()=>{const c=net.connect(${JSON.stringify(name)}),s=net.connect(${port},'127.0.0.1');c.pipe(s);s.pipe(c);const cut=()=>{c.destroy();s.destroy();};c.on('error',cut);s.on('error',cut);c.on('close',cut);s.on('close',cut);c.on('end',()=>s.setTimeout(2000,cut));}).on('close',()=>process.exit(0));console.log('up');`;

// One relay exec: `up` settles null once it listens, else to why not (its stderr, or the spawn's error); `done` once it has gone.
type Relay = { p: ChildProcess; up: Promise<string | null>; done: boolean };
function relayOf(cwd: string, port: number, dir: string, name: string): Relay {
  const p = spawn(runtimeOf() as string, ['exec', '-i', containerOf(cwd), 'node', '-e', PIPE(port, dir, name)], { stdio: ['pipe', 'pipe', 'pipe'] });
  const r: Relay = { p, up: Promise.resolve(null), done: false };
  let said = '';
  p.stderr!.on('data', (d: Buffer) => { said = (said + d.toString()).slice(-2000); });
  p.stdin!.on('error', () => undefined);
  r.up = new Promise(resolve => {
    p.stdout!.once('data', () => resolve(null));
    p.on('error', e => { r.done = true; resolve(e.message); });
    p.on('close', code => { r.done = true; resolve(said.trim() || `its relay exited ${code}`); });
  });
  return r;
}

// Dial-backs, each paired with the oldest waiting client, one with none waiting dropped.
const dialBack = (waiting: Socket[]) => (s: Socket): void => {
  s.on('error', () => s.destroy());
  const c = waiting.shift();
  if (!c || c.destroyed) { s.destroy(); return; }
  c.pipe(s);
  s.pipe(c);
  s.on('close', () => c.destroy());
  c.on('close', () => s.destroy());
};

// A host loopback port forwarded to a port in the box: one exec per forward, each client paired with the next dial-back; its socket in a folder only that box mounts read-only; a dead relay restarts on the next connection, one that never starts throws.
export async function forward(cwd: string, port: number): Promise<{ port: number; close: () => Promise<void> }> {
  const dir = forwardDir(copies.get(cwd)?.at ?? cwd, containerOf(cwd)), name = `f${randomBytes(6).toString('hex')}.s`;
  // The file reached through its folder's descriptor: a short path however deep the scratch lies (a socket path is capped at 107 bytes).
  const fd = openSync(dir, 'r');
  const waiting: Socket[] = [];
  const back = createServer(dialBack(waiting));
  await new Promise<void>(resolve => back.listen(`/proc/self/fd/${fd}/${name}`, () => resolve()));
  let relay = relayOf(cwd, port, dir, name);
  const why = await relay.up;
  if (why) { back.close(); closeSync(fd); throw new Error(`the forward to port ${port} did not start: ${why}`); }
  let restart: Promise<boolean> | null = null;
  const live = (): Promise<boolean> => restart ?? (relay.done ? (restart = (async () => {
    // A dead relay owes the dials of its lines: its waiting clients cut, so the pairing stays in step.
    for (const c of waiting.splice(0)) c.destroy();
    relay = relayOf(cwd, port, dir, name);
    const again = await relay.up;
    restart = null;
    if (again) process.stderr.write(`the forward to port ${port} lost its relay: ${again}\n`);
    return !again;
  })()) : Promise.resolve(true));
  const clients = new Set<Socket>();
  const server = createServer(c => {
    clients.add(c);
    c.on('close', () => clients.delete(c));
    c.on('error', () => c.destroy());
    c.pause();
    void live().then(ok => {
      if (!ok || c.destroyed) { c.destroy(); return; }
      waiting.push(c);
      relay.p.stdin!.write('\n');
    });
  });
  // The exec's stdin ended and the exec killed, every client cut: a client holding its end open never stalls the close.
  const close = (): Promise<void> => new Promise(resolve => { relay.p.stdin!.end(); relay.p.kill(); for (const c of clients) c.destroy(); back.close(); rmSync(join(dir, name), { force: true }); closeSync(fd); server.close(() => resolve()); });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as AddressInfo).port, close })));
}

// A file the agent wrote: taken from its box when boxed (one capped regular file, never opened on the host), else read on the host; undefined when unreadable.
export function fileText(path: string, box?: string): string | undefined {
  if (box && (boxed(box) || path.startsWith(`${homeDir(box)}/`))) return take(runtimeOf() as string, containerOf(box), path, LAND_CAP).files.find(([n]) => n === basename(path))?.[1]?.toString();
  try { return readFileSync(path, 'utf-8'); } catch { return undefined; }
}

// The relay server's stop, asked at most every two seconds: the container gone, or the engine that started it (`engine`, its pid passed at the spawn) gone however it died; then the box is stopped here and the server ends for good.
export function untilGone(cwd: string, engine: number): () => boolean {
  let at = 0;
  let down = false;
  return () => {
    if (down || Date.now() - at <= 2000) return down;
    at = Date.now();
    // Orphaned (a kill, a closed terminal, a CI cancel): the box's last owner only while the pid file names this process (else a newer engine's server owns the box); its pid file goes first, so the stop never signals it.
    if (process.ppid !== engine) {
      if (fileText(serverPidFile(cwd)) === String(process.pid)) { rmSync(serverPidFile(cwd), { force: true }); stopSandbox(cwd); }
      down = true;
    }
    else down = !sandboxUp(cwd);
    return down;
  };
}

// Free space under the floor on the disk of the checkout's scratch: why, else null; checked before a build.
const FLOOR_GB = 5;
export function diskProblem(cwd: string): string | null {
  const dir = scratchDir(cwd);
  const { bavail, bsize } = statfsSync(dir);
  const gb = bavail * bsize / 1024 ** 3;
  return gb < FLOOR_GB ? `${gb.toFixed(1)} GB free on the disk of ${dir}, under the ${FLOOR_GB} GB a box's image needs: free some first` : null;
}

// The doctor's sandbox row, first: the runtime and image (built when missing), red without a runtime or on a failed build; a workflow whose sandbox is off, that it is off.
export function sandboxChecks(w: Workflow, cwd: string): Check[] {
  const box = w.sandbox?.(cwd);
  if (!box) return w.sandbox ? [check('sandbox', null, 'off: the agents run with your rights')] : [];
  const runtime = runtimeOf();
  if (!runtime) return [check('sandbox', `none (${NO_RUNTIME}): ${WAY_OUT}`)];
  const image = ensureImage(runtime, box, cwd);
  // Under a box its agents work outside of, only the project's commands are boxed.
  return [check('sandbox', image.error, `${runtime} ${image.built ? 'built ' : ''}${box.image}${box.outside ? ': the project\'s commands in it; the agents run with your rights' : ''}`)];
}

// A script that signals every process it sees, for the box only: nothing in the engine's own PID namespace, where a stub runtime's exec runs it and it would reach every process of the user's; nothing and exit 1 where it cannot read its own.
const inBox = (script: string): string[] => {
  let ns = '';
  try { ns = readlinkSync('/proc/self/ns/pid'); } catch { /* no PID namespaces here: a box still has one */ }
  return ['sh', '-c', `here=$(readlink /proc/self/ns/pid); [ -n "$here" ] || exit 1; [ "$here" != "${ns}" ] || exit 0; ${script}`];
};

// Every process in the checkout's box stopped (SIGSTOP to all but init and the caller) while `fn` writes the workspace on the host, continued after: a link swapped in mid-write needs a running box process; a box that is down runs none, one that is up and cannot be stopped throws.
export function stilled<T>(cwd: string, fn: () => T): T {
  const stopped = boxed(cwd) && run(cwd, inBox('kill -STOP -1')).code === 0;
  if (boxed(cwd) && !stopped && sandboxUp(cwd)) throw new Error('the box\'s processes could not be stopped for a write to the workspace');
  try { return fn(); } finally { if (stopped) run(cwd, inBox('kill -CONT -1')); }
}

// Orphans an agent left (children of PID 1, the box's `--init`, other than its `sleep`) killed before a gate, again until none is left (a killed one's children become PID 1's), at most 50 rounds; only in the engine's box, the one with its own tmpfs.
export const SWEEP = `if [ -d ${BOX_OWN} ]; then i=0; while [ $i -lt 50 ]; do set -- $(cat /proc/1/task/1/children); shift; [ $# -eq 0 ] && break; kill -9 "$@" 2>/dev/null; sleep 0.05; i=$((i+1)); done; fi; true`;
export const sweep = (w: Workflow, cwd: string): void => { if (w.sandbox?.(cwd)) run(cwd, inBox(SWEEP)); };
