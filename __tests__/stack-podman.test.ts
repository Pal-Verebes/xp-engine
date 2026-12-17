// The compose stack on the real runtime: only where podman, a node image and Docker Compose v2 are present (the rest of the suite fakes the runtime).
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { userInfo } from 'node:os';
import { git, repo } from './helpers/repo.js';
import { until } from './helpers/ready.js';
import { tempDir } from './helpers/temp-dir.js';
import { containerOf, run, startSandbox, stopSandbox } from '../src/sandbox.js';
import { stackName, withStack } from '../src/stack.js';
import type { Workflow } from '../src/workflow.js';

const IMAGE = 'docker.io/library/node:22-slim';
const podman = (...args: string[]): { code: number; out: string } => { const r = spawnSync('podman', args, { encoding: 'utf-8' }); return { code: r.status ?? 1, out: (r.stdout ?? '').trim() }; };
// Docker Compose v2 or later, on the line that names it: podman's provider banner may come first.
const composeMajor = Number(/Docker Compose version v(\d+)/.exec(podman('compose', 'version').out)?.[1] ?? 0);
const present = podman('image', 'exists', IMAGE).code === 0 && composeMajor >= 2;
const COMPOSE = { files: ['docker-compose.yml'], services: ['api'] };
const w: Workflow = { name: 'xp', brief: () => null, steps: [], sandbox: () => ({ image: IMAGE }), compose: () => COMPOSE };
const yml = (extra: string): string => `services:
  api:
    image: ${IMAGE}
    command: ["node", "-e", "require('http').createServer((q,r)=>r.end(process.env.MARK||'none')).listen(8080)"]
    environment:
      MARK: ${extra ? 'changed' : '"frozen $$HOME"'}
    volumes: ["./data:/data"]
${extra}  extra:
    image: ${IMAGE}
    command: ["sleep", "300"]
`;
// Asked again for up to 20 s: a service without a health check is up before it listens.
const GET = ['node', '-e', "const ask=n=>require('http').get('http://api:8080',r=>{let b='';r.on('data',d=>b+=d).on('end',()=>process.stdout.write(b));}).on('error',e=>{if(n)return setTimeout(ask,500,n-1);console.error(e.message);process.exit(3);});ask(40)"];
const OUT = "require('node:net').connect(443,'1.1.1.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(9))";

describe.runIf(present)('the compose stack on podman', () => {
  // The checkout and the engine's scratch in a plain folder of the real home: a compose installed as a snap is confined, and reads neither /tmp nor, under AppArmor, a hidden folder.
  let base: string;
  const checkout = (): string => repo(mkdtempSync(join(base, 'repo-')));
  // A podman API service of the suite's own, where compose connects: the user's podman.socket may be off; it ends by itself after ten idle minutes, should this worker be killed.
  let service: ChildProcess;
  beforeAll(async () => {
    base = mkdtempSync(join(userInfo().homedir, 'xp-stack-test-'));
    process.env.XDG_CACHE_HOME = join(base, 'cache');
    const socket = join(base, 'podman.sock');
    process.env.DOCKER_HOST = `unix://${socket}`;
    service = spawn('podman', ['system', 'service', '--time=600', process.env.DOCKER_HOST], { stdio: 'ignore' });
    await until(() => existsSync(socket), 'the podman API socket');
  }, 70_000);
  afterAll(async () => {
    try {
      if (service.exitCode !== null || service.signalCode !== null) return;
      const gone = once(service, 'exit');
      service.kill();
      await gone;
    } finally { rmSync(base, { recursive: true, force: true }); }
  });

  it('reaches a listed service by name, frozen, read-only, offline, and leaves nothing after the stop', () => {
    const cwd = checkout();
    mkdirSync(join(cwd, 'data'));
    writeFileSync(join(cwd, 'data', 'seed'), 'x\n');
    writeFileSync(join(cwd, 'docker-compose.yml'), yml(''));
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'compose');
    const stack = stackName(cwd), api = `${stack}-api-1`;
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    try {
      expect(run(cwd, GET).stdout).toBe('frozen $HOME');
      expect(podman('ps', '--format', '{{.Names}}').out.split('\n')).not.toContain(`${stack}-extra-1`);
      writeFileSync(join(cwd, 'docker-compose.yml'), yml('    privileged: true\n'));
      expect(withStack(w, cwd, () => run(cwd, GET).stdout)).toBe('frozen $HOME');
      expect(run(cwd, ['cat', '/etc/resolv.conf']).stdout).toMatch(/^options timeout:1 attempts:5$/m);
      expect(podman('inspect', api, '--format', '{{.HostConfig.Privileged}}').out).toBe('false');
      expect(podman('exec', api, 'sh', '-c', 'touch /data/x').code).not.toBe(0);
      expect(podman('exec', api, 'node', '-e', OUT).code).toBe(9);
    } finally {
      stopSandbox(cwd);
    }
    expect(podman('ps', '-a', '--filter', `name=${stack}`, '--format', '{{.Names}}').out).toBe('');
    expect(podman('network', 'exists', stack).code).not.toBe(0);
    expect(podman('volume', 'ls', '--filter', `name=${stack}`, '--format', '{{.Name}}').out).toBe('');
  }, 300_000);

  // A run killed under `timeout` left its stack up for hours once its checkout was gone.
  it('removes a gone checkout\'s service, volume and network at the next start, never those of a checkout that exists', () => {
    const composed = (): string => {
      const cwd = checkout();
      writeFileSync(join(cwd, 'docker-compose.yml'), `services:\n  api:\n    image: ${IMAGE}\n    command: ["sleep", "300"]\n    volumes: ["data:/data"]\nvolumes:\n  data:\n`);
      git(cwd, 'add', '-A');
      git(cwd, 'commit', '-q', '-m', 'compose');
      return cwd;
    };
    const parts = (stack: string): string[] => [['ps', '-a', '--format', '{{.Names}}'], ['network', 'ls', '--format', '{{.Name}}'], ['volume', 'ls', '--format', '{{.Name}}']]
      .flatMap(([...args]) => podman(...args).out.split('\n').filter(n => n.startsWith(stack))).sort();
    const [gone, kept, next] = [composed(), composed(), checkout()];
    const plain: Workflow = { ...w, compose: undefined };
    // A path with a newline, alive: its label's first line names no folder.
    const line = join(mkdtempSync(join(base, 'line-')), 'a\nb');
    mkdirSync(line);
    repo(line);
    try {
      startSandbox(plain, line, tempDir('xp-plugin-'));
      const box = parts(containerOf(line));
      expect(box).toHaveLength(5);
      for (const cwd of [gone, kept]) startSandbox(w, cwd, tempDir('xp-plugin-'));
      const all = (cwd: string): string[] => ['', '-api-1', '_data'].map(part => stackName(cwd) + part).sort();
      expect(parts(stackName(gone))).toEqual(all(gone));
      rmSync(gone, { recursive: true });
      startSandbox(plain, next, tempDir('xp-plugin-'));
      expect(parts(stackName(gone))).toEqual([]);
      expect(parts(stackName(kept))).toEqual(all(kept));
      expect(parts(containerOf(line))).toEqual(box);
    } finally {
      for (const cwd of [gone, kept, next, line]) stopSandbox(cwd);
    }
  }, 300_000);

  it('names a service that exits instead of coming up, with its last log lines, and leaves no box', () => {
    const cwd = checkout();
    writeFileSync(join(cwd, 'docker-compose.yml'), `services:\n  api:\n    image: ${IMAGE}\n    command: ["sh", "-c", "echo dying-now; exit 1"]\n`);
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'compose');
    expect(() => startSandbox(w, cwd, tempDir('xp-plugin-'))).toThrow(/api did not come up:[\s\S]*dying-now/);
    expect(podman('ps', '-a', '--filter', `name=${stackName(cwd)}`, '--format', '{{.Names}}').out).toBe('');
  }, 300_000);
});
