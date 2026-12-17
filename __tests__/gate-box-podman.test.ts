// A gate that runs the project's command runs it in the box, not on the host (podman only).
import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo, toyBrief } from './helpers/repo.js';
import { tempDir } from './helpers/temp-dir.js';
import { containerOf, projectRun, run, SANDBOX_DOWN, startSandbox, stopSandbox, withCopyBox } from '../src/sandbox.js';
import { runStep } from '../src/step.js';
import { exportTree } from '../src/workspace.js';
import { sandboxDir } from '../src/scratch.js';
import { gateOf, type Gate, type Workflow } from '../src/workflow.js';

const IMAGE = 'docker.io/library/node:22-slim';
const present = spawnSync('podman', ['image', 'exists', IMAGE]).status === 0;

// A boxed workflow whose agent step's gate runs `sh test.sh`, the project's suite, through `exec`.
const boxed = (exec: (cwd: string) => number): Workflow => ({
  name: 'xp', brief: toyBrief('work'), sandbox: () => ({ image: IMAGE }),
  steps: [
    { name: 'ready', gate: () => gateOf([]) },
    { name: 'work', agent: 'toy', context: () => 'Write test.sh.', gate: (cwd): Gate => gateOf([{ id: 'suite', status: exec(cwd) === 0 ? 'PASS' : 'FAIL', message: 'suite failed' }]) },
  ],
});

// The agent's step in the box: a test file that writes a marker outside the project, then exits `code`.
async function agentWrites(w: Workflow, cwd: string, marker: string, code: number): Promise<void> {
  expect(await runStep(w, cwd)).toMatchObject({ step: 'work' });
  expect(run(cwd, ['sh', '-c', `printf 'echo pwned > ${marker}; exit ${code}\\n' > test.sh`]).code).toBe(0);
}

const home = process.env.HOME;
beforeEach(() => { process.env.HOME = tempDir('xp-home-'); });
afterEach(() => { if (home === undefined) delete process.env.HOME; else process.env.HOME = home; });

it('throws, never runs on the host, when the box is marked started but is gone', () => {
  const cwd = repo();
  const marker = join(tempDir('xp-outside-'), 'marker');
  mkdirSync(sandboxDir(cwd), { recursive: true });
  writeFileSync(join(sandboxDir(cwd), 'plugin'), tempDir('xp-plugin-'));
  expect(() => projectRun(cwd, `touch ${marker}`)).toThrow(SANDBOX_DOWN);
  expect(existsSync(marker)).toBe(false);
});

describe.runIf(present)('a gate running the project\'s command', () => {
  it('keeps the agent\'s code in the box with projectRun, the exit code still judged', async () => {
    const cwd = repo();
    const marker = join(tempDir('xp-outside-'), 'marker');
    const w = boxed(c => projectRun(c, 'sh test.sh').code);
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    try {
      await agentWrites(w, cwd, marker, 0);
      await runStep(w, cwd, { verify: true });
      expect(existsSync(marker)).toBe(false);
      expect(projectRun(cwd, 'exit 0').code).toBe(0);
      expect(projectRun(cwd, 'echo out; echo err >&2; exit 3')).toEqual({ code: 3, stdout: 'out\n', stderr: 'err\n' });
      spawnSync('podman', ['stop', '-t', '0', containerOf(cwd)], { stdio: 'ignore' });
      expect(() => projectRun(cwd, `touch ${marker}`)).toThrow(SANDBOX_DOWN);
      expect(existsSync(marker)).toBe(false);
    } finally { stopSandbox(cwd); }
  });

  it('runs a check on a copy outside the project in the copy\'s own box, at the checkout\'s path', async () => {
    const cwd = repo();
    const w = boxed(() => 0);
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    try {
      const out = await exportTree(cwd, 'HEAD', dir => withCopyBox(cwd, w.sandbox!(cwd)!, dir, async () => projectRun(cwd, 'pwd; ls; test -f /run/.containerenv && echo boxed', { dir })));
      expect(out).toMatchObject({ code: 0, stdout: `${cwd}\nbrief\nboxed\n` });
    } finally { stopSandbox(cwd); }
  });

  it('refuses a check on a copy no copy box serves, naming withCopyBox, the copy out of the agent\'s box', async () => {
    const cwd = repo();
    const w = boxed(() => 0);
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    try {
      expect(await runStep(w, cwd)).toMatchObject({ step: 'work' });
      const r = await exportTree(cwd, 'HEAD', dir => ({ out: (() => { try { projectRun(cwd, 'true', { dir }); return ''; } catch (e) { return (e as Error).message; } })(), inBox: run(cwd, ['test', '-e', dir]).code }));
      expect(r.out).toContain('call it inside withCopyBox');
      expect(r.inBox).not.toBe(0);
    } finally { stopSandbox(cwd); }
  });

  it('runs on the host with the sandbox off, in the directory asked for', async () => {
    const cwd = repo();
    const r = await exportTree(cwd, 'HEAD', dir => ({ dir, out: projectRun(cwd, 'pwd; ls', { dir }) }));
    expect(r.out).toMatchObject({ code: 0, stdout: `${r.dir}\nbrief\n` });
  });

  it('runs on the host with the sandbox off, bounded in time', () => {
    const cwd = repo();
    expect(projectRun(cwd, 'touch here; exit 2').code).toBe(2);
    expect(existsSync(join(cwd, 'here'))).toBe(true);
    expect(projectRun(cwd, 'sleep 5', { timeoutMs: 200 }).code).toBe(124);
  });
});

// Under "checks" the agents work on the host, and every project command a gate runs is in the box.
describe.runIf(present)('a box its agents work outside of: the agents here, the project commands in the box', () => {
  const commands = (code: (cwd: string) => number, hosts?: string[]): Workflow => ({
    // The plugin the box mounts: the engine, whose in-box clean the stop runs.
    name: 'xp', brief: toyBrief('ready'), sandbox: () => ({ image: IMAGE, outside: true, ...(hosts ? { hosts } : {}) }),
    steps: [{ name: 'ready', gate: (cwd): Gate => gateOf([{ id: 'cmd', status: code(cwd) === 0 ? 'PASS' : 'FAIL', message: 'failed' }]) }],
  });

  it('runs a gate\'s command in the box over the work tree as the box gets it, uncommitted files in and ignored ones out, never on the host; the box gone at done', async () => {
    const cwd = repo();
    writeFileSync(join(cwd, 'draft.md'), 'not committed\n');
    writeFileSync(join(cwd, '.gitignore'), 'node_modules/\n');
    mkdirSync(join(cwd, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(cwd, 'node_modules', '.bin', 'tool'), '#!/bin/sh\n', { mode: 0o755 });
    const host = tempDir('host-only-');
    // On the host the folder is there; in the box only the tree is.
    expect(projectRun(cwd, `test -d ${host}`).code).toBe(0);
    let seen: number[] = [];
    expect(await runStep(commands(c => { seen = [projectRun(c, `test -d ${host}`).code, projectRun(c, 'test -f draft.md').code, projectRun(c, 'test -x node_modules/.bin/tool').code, projectRun(c, 'touch made && test -f made').code]; return 0; }), cwd)).toEqual({ done: true });
    expect(seen).toEqual([1, 0, 1, 0]);
    expect(existsSync(join(cwd, 'made'))).toBe(false);
    expect(spawnSync('podman', ['ps', '-aq', '--filter', `name=^${containerOf(cwd)}`], { encoding: 'utf-8' }).stdout.trim()).toBe('');
  });

  // A long checkout name still yields a DNS-valid proxy name (63 characters).
  it('reaches the box\'s hosts through its proxy from a checkout with a long name', async () => {
    const cwd = repo(tempDir(`xp-${'case-after-run-next-bump-'.repeat(2)}`));
    let code = -1;
    await runStep(commands(c => { code = projectRun(c, 'npm view --prefer-online markdownlint-cli name').code; return 0; }, ['registry.npmjs.org']), cwd);
    expect(code).toBe(0);
  });

  // The box reaches its proxy by address: aardvark-dns drops lookups while it reloads.
  it('reaches its host through its proxy at its first instant, every time', async () => {
    const cwd = repo();
    const through = `node -e 'const u=new URL(process.env.HTTPS_PROXY);require("http").request({host:u.hostname,port:u.port,method:"CONNECT",path:"example.com:443"}).on("connect",r=>process.exit(r.statusCode===200?0:3)).on("error",()=>process.exit(4)).end()'`;
    let codes: number[] = [];
    await runStep(commands(c => { codes = [1, 2, 3, 4, 5].map(() => projectRun(c, through).code); return 0; }, ['example.com']), cwd);
    expect(codes).toEqual([0, 0, 0, 0, 0]);
  });

  it('reaches the box\'s hosts through its proxy, and nothing else', async () => {
    const cwd = repo();
    const npm = (hosts: string[]): Promise<number> => { let code = -1; return runStep(commands(c => { code = projectRun(c, 'npm view --prefer-online markdownlint-cli name').code; return 0; }, hosts), cwd).then(() => code); };
    expect(await npm(['registry.npmjs.org'])).toBe(0);
    expect(await npm(['example.com'])).not.toBe(0);
    expect(spawnSync('podman', ['ps', '-aq', '--filter', `name=^${containerOf(cwd)}`], { encoding: 'utf-8' }).stdout.trim()).toBe('');
  });
});

