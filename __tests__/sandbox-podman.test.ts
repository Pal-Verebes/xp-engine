// The sandbox on the real runtime: only where podman and a node image are present (the rest of the suite fakes the runtime); copy boxes and the home in files of their own, run in parallel.
import { afterEach, describe, it, expect, vi } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repo } from './helpers/repo.js';
import { tempDir } from './helpers/temp-dir.js';
import { BOX_LACKS, containerOf, projectRun, relayDir, forward, killIn, run, sandboxSwitch, sandboxUp, spawnIn, startSandbox, stopSandbox, sweep, SWEEP } from '../src/sandbox.js';
import { runStep } from '../src/step.js';
import { bringBack, handOut, workspaceDir } from '../src/workspace.js';
import { exportsDir } from '../src/scratch.js';
import { gateOf, type Workflow } from '../src/workflow.js';

const IMAGE = 'docker.io/library/node:22-slim';
const present = spawnSync('podman', ['image', 'exists', IMAGE]).status === 0;
const w: Workflow = { name: 'xp', brief: () => null, steps: [], sandbox: () => ({ image: IMAGE, mounts: ['deps'] }) };

describe.runIf(present)('the sandbox on podman', () => {
  it('hides the checkout\'s git and the world, and reaches and kills a server inside', async () => {
    process.env.HOME = tempDir('xp-home-');
    const cwd = repo();
    // The server in the checkout: the box starts with the checkout's tree alone.
    writeFileSync(join(cwd, 'server.js'), "require('node:http').createServer((q, r) => r.end('inside')).listen(4567, '127.0.0.1');");
    mkdirSync(join(cwd, 'deps'));
    writeFileSync(join(cwd, 'deps', 'lib.js'), 'host\n');
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    try {
      expect(sandboxUp(cwd)).toBe(true);
      expect(run(cwd, ['sh', '-c', 'echo agent > deps/lib.js && mkdir deps/.cache && cat deps/lib.js']).stdout).toBe('agent\n');
      expect(readFileSync(join(cwd, 'deps', 'lib.js'), 'utf-8')).toBe('host\n');
      expect(existsSync(join(cwd, 'deps', '.cache'))).toBe(false);
      expect(run(cwd, ['ls', '-a']).stdout?.split('\n')).toEqual(['.', '..', '.git', 'brief', 'deps', 'server.js', '']);
      expect(run(cwd, ['node', '-e', "require('node:net').connect(443, '1.1.1.1').on('connect', () => process.exit(0)).on('error', () => process.exit(9))"]).code).toBe(9);
      const refused = run(cwd, ['node', '-e', "const u=new URL(process.env.HTTPS_PROXY);require('node:net').connect(Number(u.port),u.hostname,function(){this.write('CONNECT example.com:443 HTTP/1.1\\r\\n\\r\\n');}).on('data',d=>{process.stdout.write(String(d).split('\\r\\n')[0]);process.exit(0);})"]);
      expect(refused.stdout).toBe('HTTP/1.1 403 Forbidden');
      // A client that resets after its refusal leaves the proxy up.
      run(cwd, ['node', '-e', "const u=new URL(process.env.HTTPS_PROXY);const s=require('node:net').connect(Number(u.port),u.hostname,()=>s.write('CONNECT example.com:443 HTTP/1.1\\r\\n\\r\\n'));s.on('data',()=>{s.resetAndDestroy();setTimeout(()=>process.exit(0),200);})"]);
      expect(run(cwd, ['node', '-e', "const u=new URL(process.env.HTTPS_PROXY);require('node:net').connect(Number(u.port),u.hostname,function(){this.write('CONNECT example.com:443 HTTP/1.1\\r\\n\\r\\n');}).on('data',d=>{process.stdout.write(String(d).split('\\r\\n')[0]);process.exit(0);})"]).stdout).toBe('HTTP/1.1 403 Forbidden');
      const { child, pid } = spawnIn(cwd, 'node server.js');
      const leader = await pid;
      const http = await forward(cwd, 4567);
      let text = '';
      for (let i = 0; i < 50 && !text; i++) { try { text = await (await fetch(`http://127.0.0.1:${http.port}/`)).text(); } catch { await new Promise(r => setTimeout(r, 100)); } }
      expect(text).toBe('inside');
      // The host's socket in a folder the box mounts read-only: it can neither remove nor relink it.
      expect(run(cwd, ['sh', '-c', `rm -f ${join(relayDir(cwd), 'fwd', containerOf(cwd))}/f*.s`]).code).not.toBe(0);
      const many = await Promise.all(Array.from({ length: 20 }, async () => (await fetch(`http://127.0.0.1:${http.port}/`)).text()));
      expect(many).toEqual(Array(20).fill('inside'));
      const exited = new Promise(resolve => child.on('exit', resolve));
      killIn(cwd, leader, 'INT');
      expect(await exited).toBe(130);
      // The relay inside gone with its forward: a signal to the host's exec alone would leave it idle in the box.
      const relays = (): string => run(cwd, ['sh', '-c', 'for f in /proc/[0-9]*/cmdline; do tr "\\0" " " < $f; echo; done 2>/dev/null | grep -c "node:readlin[e]" || true']).stdout?.trim() ?? '';
      expect(relays()).toBe('1');
      await http.close();
      for (let i = 0; i < 20 && relays() !== '0'; i++) await new Promise(r => setTimeout(r, 100));
      expect(relays()).toBe('0');
    } finally {
      stopSandbox(cwd);
    }
    expect(sandboxUp(cwd)).toBe(false);
  }, 120_000);

  it('kills a worker that left the process group', async () => {
    process.env.HOME = tempDir('xp-home-');
    const cwd = repo();
    mkdirSync(workspaceDir(cwd), { recursive: true });
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    const left = () => run(cwd, ['sh', '-c', "for p in /proc/[0-9]*; do tr '\\0' ' ' < $p/cmdline; echo; done | grep -c '^sleep 1000'"]).stdout?.trim();
    try {
      const { child, pid } = spawnIn(cwd, 'setsid sleep 1000 & sleep 1000');
      const leader = await pid;
      for (let i = 0; i < 50 && left() !== '2'; i++) await new Promise(r => setTimeout(r, 100));
      expect(left()).toBe('2');
      const exited = new Promise(resolve => child.on('exit', resolve));
      killIn(cwd, leader, 'KILL');
      await exited;
      expect(left()).toBe('0');
    } finally {
      stopSandbox(cwd);
    }
  }, 120_000);

  it('kills a worker that left the group through INT then KILL', async () => {
    process.env.HOME = tempDir('xp-home-');
    const cwd = repo();
    mkdirSync(workspaceDir(cwd), { recursive: true });
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    const left = () => run(cwd, ['sh', '-c', "for p in /proc/[0-9]*; do tr '\\0' ' ' < $p/cmdline; echo; done | grep -c '^sleep 1000'"]).stdout?.trim();
    try {
      const { child, pid } = spawnIn(cwd, 'setsid sleep 1000 & sleep 1000');
      const leader = await pid;
      for (let i = 0; i < 50 && left() !== '2'; i++) await new Promise(r => setTimeout(r, 100));
      expect(left()).toBe('2');
      const exited = new Promise(resolve => child.on('exit', resolve));
      killIn(cwd, leader, 'INT');
      await exited;
      await new Promise(r => setTimeout(r, 2000));
      killIn(cwd, leader, 'KILL');
      expect(left()).toBe('0');
    } finally {
      stopSandbox(cwd);
    }
  }, 120_000);

  it('reaches a server on the machine through host:<port>', async () => {
    process.env.HOME = tempDir('xp-home-');
    const cwd = repo();
    mkdirSync(workspaceDir(cwd), { recursive: true });
    // A server on 127.0.0.1 is unreachable from a podman container; 0.0.0.0 is.
    // In its own process: run() blocks this one while the box asks.
    const server = spawn(process.execPath, ['-e', "const s=require('node:http').createServer((q,r)=>r.end('from the machine')).listen(0,'0.0.0.0',()=>console.log(s.address().port));"], { stdio: ['ignore', 'pipe', 'inherit'] });
    const port = await new Promise<number>(res => server.stdout!.once('data', d => res(Number(String(d).trim()))));
    const boxed: Workflow = { ...w, sandbox: () => ({ image: IMAGE, hosts: [`host:${port}`] }) };
    startSandbox(boxed, cwd, tempDir('xp-plugin-'));
    try {
      const get = "const u=new URL(process.env.HTTP_PROXY);require('node:http').get({host:u.hostname,port:u.port,path:'http://'+process.env.XP_HOST+':'+process.argv[1]+'/'},r=>{let b='';r.on('data',c=>b+=c);r.on('end',()=>process.stdout.write(r.statusCode+' '+b));}).on('error',e=>{process.stdout.write(String(e));});";
      expect(run(cwd, ['node', '-e', get, String(port)]).stdout).toBe('200 from the machine');
      expect(run(cwd, ['node', '-e', get, String(port + 1)]).stdout).toBe('403 ');
    } finally {
      stopSandbox(cwd);
      server.kill();
    }
  }, 120_000);

  it('starts with an ignored file and an ignored directory', () => {
    process.env.HOME = tempDir('xp-home-');
    const cwd = repo();
    mkdirSync(workspaceDir(cwd), { recursive: true });
    writeFileSync(join(cwd, '.gitignore'), 'data.db\ncache/\n');
    writeFileSync(join(cwd, 'data.db'), 'rows\n');
    mkdirSync(join(cwd, 'cache'));
    writeFileSync(join(cwd, 'cache', 'entry'), 'x\n');
    const boxed: Workflow = { ...w, sandbox: () => ({ image: IMAGE, mounts: ['data.db', 'cache'] }) };
    startSandbox(boxed, cwd, tempDir('xp-plugin-'));
    try {
      expect(sandboxUp(cwd)).toBe(true);
      expect(run(cwd, ['cat', 'data.db']).stdout).toBe('rows\n');
      expect(run(cwd, ['ls', 'cache']).stdout).toBe('entry\n');
    } finally { stopSandbox(cwd); }
  }, 120_000);

  it('sweeps a process an agent left running in the box, the box itself kept', () => {
    process.env.HOME = tempDir('xp-home-');
    const cwd = repo();
    mkdirSync(workspaceDir(cwd), { recursive: true });
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    try {
      const left = (): string => run(cwd, ['sh', '-c', 'for p in /proc/[0-9]*; do tr "\\0" " " < $p/cmdline 2>/dev/null; echo; done | grep -c "^sleep 301" || true']).stdout!.trim();
      run(cwd, ['sh', '-c', '(sleep 301 &) ; true']);
      expect(left()).toBe('1');
      sweep(w, cwd);
      expect(left()).toBe('0');
      // A left process's children, reparented to the box's init only when the sweep kills their parent, go too.
      run(cwd, ['sh', '-c', '(sh -c "sleep 301 & sleep 301" &) ; true']);
      expect(left()).toBe('2');
      sweep(w, cwd);
      expect(left()).toBe('0');
      expect(sandboxUp(cwd)).toBe(true);
    } finally { stopSandbox(cwd); }
  }, 120_000);

  it('runs no box process while the host writes the workspace: a link swapped in mid-write needs one', async () => {
    process.env.HOME = tempDir('xp-home-');
    const cwd = repo();
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    const tick = join(exportsDir(cwd), 'tick');
    const { child } = spawnIn(cwd, `while :; do date +%s%N > ${tick}; sleep 0.01; done`);
    // Every host git that writes the workspace notes a box process that ran during it.
    const bin = tempDir('xp-shim-');
    const live = join(bin, 'live');
    const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).stdout.trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" --work-tree "*) a=$(cat ${tick}); sleep 0.3; [ "$a" = "$(cat ${tick})" ] || echo "$*" >> ${live};; esac\nexec ${real} "$@"\n`);
    chmodSync(join(bin, 'git'), 0o755);
    const path = process.env.PATH;
    try {
      await new Promise(r => setTimeout(r, 500));
      process.env.PATH = `${bin}:${path ?? ''}`;
      writeFileSync(join(cwd, 'a.txt'), 'a\n');
      handOut(w, cwd);
      writeFileSync(join(workspaceDir(cwd), 'b.txt'), 'b\n');
      bringBack(w, cwd);
    } finally { process.env.PATH = path; child.kill(); stopSandbox(cwd); }
    expect(existsSync(live) ? readFileSync(live, 'utf-8') : '').toBe('');
  }, 120_000);

  it('sweeps nothing in a CI container under --init: its daemon survives a stub runtime\'s gate', () => {
    process.env.HOME = tempDir('xp-home-');
    const job = 'sh -c "sleep 301 & exit"; sleep 0.3; sh -c "$SWEEP"; sleep 0.3; for p in /proc/[0-9]*; do tr "\\0" " " < $p/cmdline 2>/dev/null; echo; done | grep -c "^sleep 301" || true';
    const r = spawnSync('podman', ['run', '--rm', '--init', '-e', `SWEEP=${SWEEP}`, IMAGE, 'sh', '-c', job], { encoding: 'utf-8' });
    expect(r.stdout.trim()).toBe('1');
  }, 120_000);

  it('lets a command overlay XP_TREE in a user namespace of its own', () => {
    process.env.HOME = tempDir('xp-home-');
    const cwd = repo();
    mkdirSync(workspaceDir(cwd), { recursive: true });
    writeFileSync(join(cwd, 'a'), 'hi\n');
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    try {
      const view = 'd=$(mktemp -d -p /xp-engine-own) && unshare -Urm sh -c "mount -t tmpfs t $d && mkdir $d/u $d/k $d/m && mount -t overlay overlay -o lowerdir=$XP_TREE,upperdir=$d/u,workdir=$d/k $d/m && cat $d/m/a"';
      const r = run(cwd, ['sh', '-c', view]);
      expect(r.stderr).toBe('');
      expect(r.stdout).toBe('hi\n');
    } finally { stopSandbox(cwd); }
  }, 120_000);

  // Builder replay row 1: a tool the box lacks halts the step, its remedy the box's recipe.
  it('throws BOX_LACKS on a project command whose first word the box lacks, naming the Containerfile; a deeper 127 is its exit', () => {
    process.env.HOME = tempDir('xp-home-');
    const cwd = repo();
    mkdirSync(workspaceDir(cwd), { recursive: true });
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    try {
      expect(() => projectRun(cwd, 'xp-no-such-tool')).toThrow(new RegExp(`^${BOX_LACKS}: xp-no-such-tool: exit 127: .*not found; the box lacks it: \\.xp-engine/sandbox/Containerfile$`));
      expect(projectRun(cwd, "sh -c 'xp-no-such-tool'").code).toBe(127);
    } finally { stopSandbox(cwd); }
  }, 120_000);

});

// A running box whose inputs changed since its start halts the next step, naming them: hosts, mounts, the image (a Containerfile changed).
const PLUGIN = join(import.meta.dirname, '..');
const BOX = join('.xp-engine', 'sandbox');
const CONTAINERFILE = (v: string): string => `ARG BASE\nFROM \${BASE}\nRUN echo ${v} > /marker\n`;

// The box's input files written at HEAD.
const lay = (cwd: string, files: Record<string, string>): void => {
  mkdirSync(join(cwd, BOX), { recursive: true });
  for (const [f, text] of Object.entries(files)) writeFileSync(join(cwd, BOX, f), text);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', 'box inputs');
};

// The project's box on the node image (CI=true would turn it off), and one step whose gate runs in it.
const project: Workflow = {
  name: 'xp', brief: c => git(c, 'log', '--format=%s').includes('xp [01-x]: ready') ? null : join(c, 'brief', '01-x.md'),
  sandbox: c => sandboxSwitch(undefined, { image: IMAGE }, c),
  steps: [{ name: 'ready', gate: c => gateOf([{ id: 'box', status: projectRun(c, 'true').code === 0 ? 'PASS' : 'FAIL', message: 'box' }]) }],
};

afterEach(() => { vi.unstubAllEnvs(); });

describe.runIf(present)('a box started from inputs that changed since', () => {
  // Each red before the check: the step landed ({ done: true }) in the old box.
  it.each([
    ['hosts', { hosts: 'b.example\n' }, (cwd: string) => !spawnSync('podman', ['inspect', '--format', '{{json .Config.Cmd}}', `${containerOf(cwd)}-proxy`], { encoding: 'utf-8' }).stdout.includes('b.example')],
    ['mounts', { mounts: 'deps\ndeps2\n' }, (cwd: string) => run(cwd, ['test', '-f', 'deps2/f']).code !== 0],
    ['image', { Containerfile: CONTAINERFILE('v2') }, (cwd: string) => run(cwd, ['cat', '/marker']).stdout === 'v1\n'],
  ])('halts the next step naming the changed %s, where the old box would land it silently (red: done)', async (name, change, stale) => {
    process.env.HOME = tempDir('xp-home-');
    vi.stubEnv('CI', '');
    const cwd = repo();
    writeFileSync(join(cwd, '.gitignore'), 'deps/\ndeps2/\n');
    for (const d of ['deps', 'deps2']) { mkdirSync(join(cwd, d)); writeFileSync(join(cwd, d, 'f'), d); }
    lay(cwd, { hosts: 'a.example\n', mounts: 'deps\n', Containerfile: CONTAINERFILE('v1') });
    startSandbox(project, cwd, PLUGIN);
    let r, old;
    try {
      lay(cwd, change);
      old = stale(cwd);
      r = await runStep(project, cwd);
    } finally { stopSandbox(cwd); }
    expect(old).toBe(true);
    expect(r).toEqual({ halt: expect.stringMatching(new RegExp(`^the box was started before its (.*, )?${name}(, .*)? changed: `)) });
  }, 300_000);
});
