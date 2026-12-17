import { describe, it, expect, beforeEach } from 'vitest';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers/temp-dir.js';
import { git, repo } from './helpers/repo.js';
import { fakeRuntime } from './helpers/runtime.js';
import { scratchDir, stackFile } from '../src/scratch.js';
import { bindProblem, fileProblem, freeze, pinnedSet, stackName, started, upStack, withStack } from '../src/stack.js';

// A fixture with /CHECKOUT replaced by the given root.
const fixture = (file: string, root = '/CHECKOUT'): any => JSON.parse(readFileSync(join(__dirname, 'fixtures', 'compose', file), 'utf-8').replaceAll('/CHECKOUT', root));
const web = fixture('web.json');
const nets = fixture('named-nets.json');

describe('the stack frozen from compose', () => {
  it('names the stack after the box, lowercased, dots to dashes', () => {
    expect(stackName('/p/my.site')).toMatch(/^sandbox-my-site-[0-9a-f]{8}-stack$/);
  });

  it('starts the listed services and what they depend on', () => {
    expect(started(web, ['api', 'mail'])).toEqual(['api', 'db', 'mail']);
  });

  it('pins the compose files and each started service\'s build inputs', () => {
    expect(pinnedSet(web, '/CHECKOUT', { files: ['docker-compose.yml'], services: ['api'] })).toEqual(['api', 'api/Dockerfile', 'docker-compose.yml']);
    expect(pinnedSet(web, '/CHECKOUT', { files: ['c.yml'], services: ['front'] })).toEqual(['api', 'c.yml', 'front', 'front/Dockerfile']);
  });

  it('boxed: no container name, no port, every service on the stack network only', () => {
    const f = freeze(web, 'n-stack', true);
    expect(f.services.api.container_name).toBeUndefined();
    expect(f.services.db.ports).toBeUndefined();
    expect(Object.values(f.services).every((s: any) => JSON.stringify(s.networks) === '{"stack":null}')).toBe(true);
    expect(f.networks).toEqual({ stack: { name: 'n-stack', external: true } });
    expect(f.volumes.data.name).toBe('n-stack_data');
  });

  it('puts a named-network service on the stack network and makes every bind read-only', () => {
    const f = freeze(nets, 'n-stack', true);
    expect(f.services.db.networks).toEqual({ stack: null });
    expect(f.services.db.volumes.every((v: any) => v.type !== 'bind' || v.read_only)).toBe(true);
    expect(f.volumes.pgdata.name).toBe('n-stack_pgdata');
  });

  it('unboxed: keeps the declared networks and ports, binds still read-only', () => {
    const f = freeze(nets, 'n-stack', false);
    expect(f.services.db.networks).toEqual(nets.services.db.networks);
    expect(f.services.db.ports).toEqual(nets.services.db.ports);
    expect(f.networks).toEqual(nets.networks);
    expect(f.services.db.volumes[1].read_only).toBe(true);
    expect(freeze(web, 'n-stack', false).services.api.container_name).toBeUndefined();
  });

  it('keeps a service\'s and a volume\'s own labels beside the engine\'s, which win', () => {
    const own = { 'xp-engine.checkout': '/p' };
    const labels = { role: 'primary', 'xp-engine.checkout': '/other' };
    const f = freeze({ services: { db: { labels } }, volumes: { data: { labels } } }, 's', true, own);
    for (const part of [f.services.db, f.volumes.data]) expect(part.labels).toEqual({ role: 'primary', ...own });
  });

  it('refuses a bind that resolves outside the checkout or into .git', () => {
    const root = tempDir('stack-'), outside = tempDir('outside-');
    mkdirSync(join(root, 'geo-data'));
    mkdirSync(join(root, '.git'));
    mkdirSync(join(root, 'db-init'));
    mkdirSync(join(root, 'geo-data', 'osrm'));
    expect(bindProblem(freeze(fixture('named-nets.json', root), 's', true), root)).toBeNull();
    const linked = tempDir('linked-');
    mkdirSync(join(linked, 'geo-data'));
    mkdirSync(join(linked, '.git'));
    symlinkSync(outside, join(linked, 'db-init'));
    symlinkSync(join(linked, '.git'), join(linked, 'geo-data', 'osrm'));
    const f = freeze(fixture('named-nets.json', linked), 's', true);
    expect(bindProblem(f, linked)).toBe(`db: ${join(linked, 'db-init')} resolves to ${outside}`);
    f.services.db.volumes.pop();
    expect(bindProblem(f, linked)).toBe(`osrm: ${join(linked, 'geo-data', 'osrm')} resolves to ${join(linked, '.git')}`);
  });

  it('refuses compose features the stack does not support yet, naming the first', () => {
    const root = tempDir('stack-');
    writeFileSync(join(root, 'c.yml'), 'include:\n  - other.yml\nservices: {}\n');
    expect(fileProblem(root, { files: ['c.yml'], services: ['db'] }, web)).toMatch(/^c\.yml: include/);
    writeFileSync(join(root, 'c.yml'), 'services: {}\n');
    expect(fileProblem(root, { files: ['c.yml'], services: ['db'] }, fixture('web.json', root))).toBeNull();
    const hostile = fixture('hostile.json', root);
    expect(fileProblem(root, { files: ['c.yml'], services: ['app'] }, hostile)).toBe('app: build context is the whole checkout');
    hostile.services.app.build.context = join(root, 'app');
    expect(fileProblem(root, { files: ['c.yml'], services: ['app'] }, hostile)).toBe('volume opts: driver_opts are not supported');
    delete hostile.volumes.opts;
    expect(fileProblem(root, { files: ['c.yml'], services: ['app'] }, hostile)).toBe('volume ext: external volumes are not supported');
  });

  it('refuses a started service that would reach past its container, naming the key', () => {
    const root = tempDir('stack-');
    writeFileSync(join(root, 'c.yml'), 'services: {}\n');
    for (const [key, value] of [['privileged', true], ['cap_add', ['SYS_ADMIN']], ['devices', [{ source: '/dev/fuse' }]], ['pid', 'host'], ['ipc', 'host'], ['security_opt', ['label=disable']], ['userns_mode', 'host'], ['network_mode', 'host']] as const) {
      const r = fixture('web.json', root);
      r.services.db[key] = value;
      expect(fileProblem(root, { files: ['c.yml'], services: ['api'] }, r)).toBe(`db: ${key} is not supported`);
    }
  });
});

describe('withStack', () => {
  let runtime: ReturnType<typeof fakeRuntime>;
  beforeEach(() => { runtime = fakeRuntime(); });
  const spec = { files: ['docker-compose.yml'], services: ['api'] };
  const compose = { compose: () => spec };
  const boxedCompose = { compose: () => spec, sandbox: () => ({ image: 'img:1' }) };
  // A checkout whose compose resolves to web.json there; no box.
  function checkout(): string {
    const cwd = repo();
    mkdirSync(join(cwd, 'api'));
    mkdirSync(join(cwd, 'db-init'));
    writeFileSync(join(cwd, 'api', 'Dockerfile'), 'FROM x\n');
    writeFileSync(join(cwd, 'docker-compose.yml'), 'services: {}\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'compose');
    runtime.config(fixture('web.json', cwd));
    return cwd;
  }
  const verbs = (): string[] => runtime.calls().filter(c => c[0] === 'compose').map(c => c.find(a => ['config', 'up', 'down', 'logs'].includes(a)) as string);

  it('runs fn alone when the workflow declares no compose', () => {
    const cwd = checkout();
    expect(withStack({}, cwd, () => 7)).toBe(7);
    expect(runtime.calls()).toEqual([]);
  });

  it('without a box, freezes and builds the stack at every run with the declared ports, so a committed change is used', () => {
    const cwd = checkout();
    let seen: string[] = [];
    withStack(compose, cwd, () => { seen = verbs(); });
    expect(seen).toEqual(['config', 'up']);
    expect(runtime.calls().find(c => c.includes('up'))).toContain('--build');
    expect(JSON.parse(readFileSync(stackFile(cwd), 'utf-8')).services.db.ports).toBeDefined();
    withStack(compose, cwd, () => undefined);
    expect(verbs()).toEqual(['config', 'up', 'down', 'config', 'up']);
    expect(runtime.calls().filter(c => c.includes('up')).at(-1)).toContain('--build');
  });

  it('in a box, resets the frozen stack before each run without building, and refuses one never frozen', () => {
    const cwd = checkout();
    expect(() => withStack(boxedCompose, cwd, () => undefined)).toThrow('the sandbox started without its stack: restart the session');
    withStack(compose, cwd, () => undefined);
    writeFileSync(join(scratchDir(cwd), 'stack.env'), '');
    const before = runtime.calls().length;
    withStack(boxedCompose, cwd, () => undefined);
    const calls = runtime.calls().slice(before).filter(c => c[0] === 'compose');
    expect(calls.map(c => c.find(a => ['config', 'up', 'down'].includes(a)))).toEqual(['down', 'up']);
    expect(calls[1]).toContain('--no-build');
  });

  it('refuses a second run of this process while its first holds the stack, instead of waiting forever', async () => {
    const cwd = checkout();
    const first = withStack(compose, cwd, () => new Promise(r => setTimeout(r, 50)));
    expect(() => withStack(compose, cwd, () => undefined)).toThrow('the stack is already in use by this process');
    await first;
  });

  it('waits while another run holds the stack', () => {
    const cwd = checkout();
    withStack(compose, cwd, () => undefined);
    const holder = spawn('sh', ['-c', 'sleep 0.4'], { stdio: 'ignore' });
    writeFileSync(join(scratchDir(cwd), 'stack.lock'), String(holder.pid));
    const start = Date.now();
    const release = spawn('sh', ['-c', `sleep 0.3; rm -f '${join(scratchDir(cwd), 'stack.lock')}'`], { stdio: 'ignore' });
    withStack(compose, cwd, () => undefined);
    expect(Date.now() - start).toBeGreaterThanOrEqual(250);
    release.kill();
    holder.kill();
  });

  it('releases the stack only when an async run ends', async () => {
    const cwd = checkout();
    let held = false;
    await withStack(compose, cwd, async () => { await new Promise(r => setTimeout(r, 20)); held = existsSync(join(scratchDir(cwd), 'stack.lock')); });
    expect(held).toBe(true);
    expect(existsSync(join(scratchDir(cwd), 'stack.lock'))).toBe(false);
  });

  it('names the failing service\'s log lines when the stack does not come up', () => {
    const cwd = checkout();
    runtime.failUp();
    expect(() => withStack(compose, cwd, () => undefined)).toThrow(/did not come up:[\s\S]*db-1 \| boom/);
    expect(existsSync(join(scratchDir(cwd), 'stack.lock'))).toBe(false);
  });

  it('names what compose needs of this machine when compose itself fails, never when a service does', () => {
    const cwd = checkout();
    runtime.failUp();
    expect(() => withStack(compose, cwd, () => undefined)).not.toThrow(/podman\.socket/);
    rmSync(join(process.env.FAKE_RUNTIME_STATE as string, 'compose-config.json'));
    expect(() => withStack(compose, cwd, () => undefined)).toThrow(/^stack: compose config: [\s\S]*a compose that reads .* and the checkout \(one installed as a snap reads nothing under \/tmp\).*podman\.socket/);
  });

  // `up` answered by this shell line, every other call silent: no service's log lines.
  const upAnswers = (cwd: string, line: string): void => {
    withStack(compose, cwd, () => undefined);
    const bin = tempDir('xp-up-');
    writeFileSync(join(bin, 'podman'), `#!/bin/sh\ncase "$*" in *" up "*) ${line};; esac\n`);
    chmodSync(join(bin, 'podman'), 0o755);
    process.env.PATH = `${bin}:${process.env.PATH ?? ''}`;
  };

  it('names them when `up` itself fails with no service\'s log lines', () => {
    const cwd = checkout();
    upAnswers(cwd, 'echo "Cannot connect to the Docker daemon" >&2; exit 1');
    expect(() => upStack(cwd, ['db'], false)).toThrow(/did not come up:\nCannot connect to the Docker daemon; if that is no fault .*podman\.socket/);
  });

  it('never names them when the limit ended `up` with no log lines yet (a slow image pull)', () => {
    const cwd = checkout();
    upAnswers(cwd, 'trap "exit 0" TERM; while :; do sleep 0.05; done');
    expect(() => upStack(cwd, ['db'], false, 500)).toThrow(/^stack: db did not come up within 0\.5 s:\n(?![\s\S]*podman\.socket)/);
  });

  it('fails a stack that is not healthy within its limit, though podman exits 0 when the limit ends it', () => {
    const cwd = checkout();
    withStack(compose, cwd, () => undefined);
    const bin = tempDir('xp-slow-up-');
    writeFileSync(join(bin, 'podman'), '#!/bin/sh\ncase "$*" in *" up "*) trap "exit 0" TERM; while :; do sleep 0.05; done;; *) echo "db-1 | still starting";; esac\n');
    chmodSync(join(bin, 'podman'), 0o755);
    process.env.PATH = `${bin}:${process.env.PATH ?? ''}`;
    expect(() => upStack(cwd, ['db'], false, 500)).toThrow(/db did not come up within 0\.5 s:[\s\S]*db-1 \| still starting/);
  });

  it('refuses a stack whose bind was replaced by a link out of the checkout', () => {
    const cwd = checkout();
    withStack(compose, cwd, () => undefined);
    rmSync(join(cwd, 'db-init'), { recursive: true });
    symlinkSync(tempDir('outside-'), join(cwd, 'db-init'));
    expect(() => withStack(compose, cwd, () => undefined)).toThrow(/db: .*db-init resolves to/);
  });
});
