// A run in its own copy whose folder is no text job: every command in the engine's own box, the agents outside it behind their fence; on a stub runtime, then on a real box (podman only).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../src/cli.js';
import { folderWorkflow } from '../src/folder.js';
import { rows } from '../src/history.js';
import { containerOf, runtimeOf, sandboxUp, startSandbox, stockSandbox, stopSandbox } from '../src/sandbox.js';
import { drive } from '../src/step.js';
import type { Sandbox, Workflow } from '../src/workflow.js';
import { workspaceDir } from '../src/workspace.js';
import { call, commit, FLOW, flow, fresh, get, gitHere, ok, put, start, take } from './helpers/copied.js';
import { edit, fenced } from './helpers/fenced.js';
import { fakeRuntime } from './helpers/runtime.js';
import { tempDir } from './helpers/temp-dir.js';

const env = { ci: process.env.CI, path: process.env.PATH };
// The default is under test: a CI machine's `CI=true` turns the sandbox off.
beforeEach(() => { delete process.env.CI; });
afterEach(() => { process.env.PATH = env.path; if (env.ci !== undefined) process.env.CI = env.ci; });

const WRITER = { prompt: 'prompts/one.md', agent: 'writer', reads: ['.'], writes: ['.'] };
const END = { name: 'last', gate: 'mkdir -p xp-run/done && mv "$BRIEF" xp-run/done/' };
// A project with a dependency installed here, and the folder's steps.
function coded(name: string, spec: object): string {
  const dir = fresh(name);
  gitHere(dir);
  put(dir, '.gitignore', 'deps/\n');
  put(dir, 'code.txt', 'old\n');
  put(dir, 'lock.txt', 'dep 1\n');
  put(dir, 'deps/dep', 'installed\n');
  flow(dir, {}, spec);
  put(dir, '.xp-engine/sandbox/mounts', 'deps\n');
  commit(dir);
  put(dir, 'issue.md', 'make it new\n');
  return dir;
}
const at = (copy: string, stock: Sandbox): Workflow => folderWorkflow(join(copy, FLOW), { agent: 'xp-engine:agent', stock, checkout: copy });
// An agent behind its fence that writes `text` into code.txt, one text a hand-out.
const writing = (copy: string, texts: string[]) => (_l: string, prompt: string): void => {
  const agent = fenced(copy, prompt), file = join(copy, 'code.txt');
  expect(agent('Read', { file_path: file })).toBe('');
  expect(edit(agent, file, texts.shift() as string)).toBe('');
};

describe('a container job in a run\'s own copy', () => {
  let runtime: ReturnType<typeof fakeRuntime>;
  beforeEach(() => { runtime = fakeRuntime(); });
  const spec = (log: string): object => ({
    doctor: `pwd -P >> ${log}`,
    steps: [{ ...WRITER, name: 'one', context: `pwd -P >> ${log}`, skip: `pwd -P >> ${log}; false`, gate: `pwd -P >> ${log}; git status --porcelain >> ${log}; git log --format=%s >> ${log}; echo built > out.txt; grep new code.txt` }, END],
  });

  it('runs every command in the engine\'s own box, on the agent\'s work, and lands what they write', async () => {
    const log = join(tempDir('log-'), 'log'), { copy } = await start(coded('boxed', spec(log)), 'issue.md');
    expect(await drive(at(copy, { image: 'x' }), copy, writing(copy, ['bad\n', 'new\n']))).toEqual({ done: true });
    const lines = readFileSync(log, 'utf-8').trim().split('\n');
    expect([...new Set(lines.filter(l => l.startsWith('/')))]).toEqual([realpathSync(workspaceDir(copy))]);
    // Git in the box: the agent's work a change over the copy's commits.
    expect(lines).toEqual(expect.arrayContaining([' M code.txt', 'start']));
    expect(rows(copy).filter(l => l.includes('one FAIL'))).toHaveLength(1);
    expect(ok(copy, 'git', ['show', '--format=', '--name-only', 'HEAD~1']).split('\n')).toEqual(expect.arrayContaining(['code.txt', 'out.txt']));
    // The box was the engine's: gone at done, none left to a session.
    expect(runtime.calls().filter(c => c[0] === 'run' && c.includes(containerOf(copy)))).toHaveLength(1);
    expect(existsSync(join(copy, 'deps/dep'))).toBe(true);
  });

  it('fails a command whose writes the copy cannot take', async () => {
    const { copy } = await start(coded('boxed-link', { steps: [{ name: 'make', gate: 'ln -s /etc/hostname out' }, END] }), 'issue.md');
    expect(await drive(at(copy, { image: 'x' }), copy, () => undefined)).toEqual({ halt: expect.stringContaining('out links outside the project') as unknown });
    expect(existsSync(join(copy, 'out'))).toBe(false);
  });

  it('is started with a word on the container still to build, and not at all without podman or docker', async () => {
    const dir = coded('boxed-start', { steps: [{ name: 'make', gate: 'true' }, END] });
    expect((await start(dir, 'issue.md')).err).toContain('the first step builds its container, which takes some minutes\n');
    expect((await call((await start(dir, 'issue.md')).copy, [FLOW, 'step'])).out).toContain('{"done":true,');
    expect((await start(dir, 'issue.md')).out).not.toContain('builds its container');
    // A path with git and cp alone.
    const bin = tempDir('bin-');
    for (const tool of ['git', 'cp']) symlinkSync(ok(bin, 'sh', ['-c', `command -v ${tool}`]).trim(), join(bin, tool));
    const r = await start(dir, 'issue.md', { ...process.env, PATH: bin });
    expect([r.code, r.err]).toEqual([2, 'its commands run in a container, and this computer has no podman or docker: install podman first\n']);
  });

  it('asks for no session in a copy, and still for one in a plain checkout', async () => {
    const dir = coded('boxed-step', { steps: [{ name: 'make', gate: 'echo x > x.txt' }, END] }), { copy } = await start(dir, 'issue.md');
    expect((await call(copy, [FLOW, 'step'])).out).toContain('{"done":true,');
    put(dir, 'xp-run/briefs/x.md', 'x\n');
    expect((await call(dir, [FLOW, 'step'])).out).toContain('the sandbox is not running: open a session in it');
  });

  it('starts none for a text job: its commands run on the host', async () => {
    const { copy } = await start(coded('text', { sandbox: false, steps: [{ name: 'make', gate: 'pwd -P > where.txt' }, END] }), 'issue.md');
    expect((await call(copy, [FLOW, 'step'])).out).toContain('{"done":true,');
    expect(get(copy, 'where.txt').trim()).toBe(copy);
    expect(runtime.calls()).toEqual([]);
  });

  it('lets a box a killed check or doctor left behind go with its dropped copy', async () => {
    const log = join(tempDir('log-'), 'log'), dir = coded('left', spec(log)), { copy } = await start(dir, 'issue.md');
    startSandbox(at(copy, stockSandbox(ROOT)), copy, ROOT);
    expect(sandboxUp(copy)).toBe(true);
    expect((await call(dir, [FLOW, 'drop', copy])).code).toBe(0);
    expect(sandboxUp(copy)).toBe(false);
  });

  it('is checked in its copy, in a box gone after it; in the project only a text job is', async () => {
    const log = join(tempDir('log-'), 'log'), dir = coded('checked', spec(log)), { copy } = await start(dir, 'issue.md');
    const r = await call(copy, [FLOW, 'check']);
    expect([r.code, r.err]).toEqual([0, '']);
    expect(r.out).toContain('PASS trust one');
    expect(readFileSync(log, 'utf-8').split('\n')[0]).toBe(realpathSync(workspaceDir(copy)));
    expect(runtime.calls().some(c => c[0] === 'rm' && c.includes(containerOf(copy)))).toBe(true);
    rmSync(log);
    const here = await call(dir, [FLOW, 'check']);
    expect([here.code, here.err]).toEqual([2, expect.stringContaining('its commands run in a container: start a run and check it in the copy')]);
    expect(existsSync(log)).toBe(false);
    flow(dir, {}, { sandbox: false, ...spec(log) });
    await call(dir, [FLOW, 'mark']);
    expect((await call(dir, [FLOW, 'check'])).out).toContain('PASS trust one');
  });
});

const BASE = 'docker.io/library/node:22-slim';
const present = spawnSync('podman', ['image', 'exists', BASE]).status === 0;
const build = tempDir('xp-git-image-');
writeFileSync(join(build, 'Containerfile'), `FROM ${BASE}\nRUN apt-get update -qq && apt-get install -y -qq git >/dev/null && rm -rf /var/lib/apt/lists/*\n`);

describe.skipIf(!present)('a container job on podman', () => {
  it('builds its image from the whole of .xp-engine/sandbox/, runs a planted script inside only, and its result is taken', async () => {
    const marker = join(tempDir('marker-'), 'ran');
    const dir = coded('real', { doctor: 'cmp lock.txt /built/lock.txt', steps: [{ ...WRITER, name: 'one', gate: 'test -f /run/.containerenv && cat deps/dep && sh code.txt' }, END] });
    put(dir, '.xp-engine/sandbox/Containerfile', 'ARG BASE\nFROM ${BASE}\nCOPY lock.txt /built/\n');
    put(dir, '.xp-engine/sandbox/lock.txt', 'dep 1\n');
    commit(dir);
    const { copy, code } = await start(dir, 'issue.md');
    expect(code).toBe(0);
    const w = at(copy, { image: 'localhost/xp-engine-test-git:1', build });
    const image = w.sandbox!(copy)!.image;
    try {
      expect(await drive(w, copy, writing(copy, ['exit 1\n', `echo x > ${marker}; exit 0\n`]))).toEqual({ done: true });
      expect(existsSync(marker)).toBe(false);
      expect((await take(dir, copy)).out).toBe('changed code.txt\n');
      // The lock moved on, the image did not: the doctor says so before an agent starts.
      put(dir, 'lock.txt', 'dep 2\n');
      const next = (await start(dir, 'issue.md')).copy;
      expect(await drive(at(next, { image: 'localhost/xp-engine-test-git:1', build }), next, () => { throw new Error('handed out'); })).toEqual({ halt: expect.stringContaining('lock.txt') as unknown });
    } finally { stopSandbox(copy); spawnSync(runtimeOf() as string, ['rmi', '-f', image]); }
  }, 600_000);
});

