// A box its agents work outside of (a run's own copy, a workflow's suite) judges as the real run's box does: the same tree, git and doctor, its home fresh at each start (podman only).
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { git, repo } from './helpers/repo.js';
import { tempDir } from './helpers/temp-dir.js';
import { ensureImage, projectRun, startSandbox, stopSandbox } from '../src/sandbox.js';
import { drive, runStep } from '../src/step.js';
import { gateOf, type Check, type Sandbox, type Workflow } from '../src/workflow.js';

const BASE = 'docker.io/library/node:22-slim';
const present = spawnSync('podman', ['image', 'exists', BASE]).status === 0;
// A small image with git, standing in for the stock one (minutes to build).
const build = tempDir('xp-git-image-');
writeFileSync(join(build, 'Containerfile'), `FROM ${BASE}\nRUN apt-get update -qq && apt-get install -y -qq git >/dev/null && rm -rf /var/lib/apt/lists/*\n`);
const box: Sandbox = { image: 'localhost/xp-engine-test-git:1', build };
// A check that reads git, and one an ignored install would pass.
const CHECK = 'git diff --quiet HEAD...HEAD && test ! -e deps';
const row = (id: string, code: number): Check => ({ id, status: code === 0 ? 'PASS' : 'FAIL', message: `${id} failed` });

// A checkout whose ignored deps/ is installed here, as a maintainer's is.
const withDeps = (): string => {
  const cwd = repo();
  writeFileSync(join(cwd, '.gitignore'), 'deps/\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', 'ignore deps');
  mkdirSync(join(cwd, 'deps'));
  writeFileSync(join(cwd, 'deps', 'tool'), 'x');
  return cwd;
};
// The plugin a box mounts: the engine, whose in-box clean the stop runs.
const PLUGIN = join(import.meta.dirname, '..');
// The first brief whose step has not landed.
const landed = (cwd: string, name: string): boolean => git(cwd, 'log', '--format=%s').split('\n').includes(`xp [${name}]: ready`);
const briefs = (cwd: string): string | null => ['01-x', '02-y'].map(n => join(cwd, 'brief', `${n}.md`)).find(f => existsSync(f) && !landed(cwd, basename(f, '.md'))) ?? null;
const gated = (sandbox: Sandbox, doctor?: (cwd: string) => Check[]): Workflow => ({
  name: 'xp', brief: briefs, sandbox: () => sandbox, ...(doctor ? { doctor } : {}),
  steps: [{ name: 'ready', gate: c => gateOf([row('check', projectRun(c, CHECK).code)]) }],
});

const home = process.env.HOME;
let built = false;
beforeAll(() => { process.env.HOME = tempDir('xp-home-'); built = present && ensureImage('podman', box, tempDir('xp-img-')).error === null; }, 600_000);
afterAll(() => { if (home === undefined) delete process.env.HOME; else process.env.HOME = home; });

describe.skipIf(!present)('a box its agents work outside of, on podman', () => {
  it('gives a check reading git and an ignored folder the verdict the real run\'s box gives', async ctx => {
    if (!built) ctx.skip();
    const real = withDeps();
    const w = gated(box);
    startSandbox(w, real, PLUGIN);
    let boxed;
    try { boxed = await runStep(w, real); } finally { stopSandbox(real); }
    const demo = await runStep(gated({ ...box, outside: true }), withDeps());
    expect(boxed).toEqual({ done: true });
    expect(demo).toEqual(boxed);
  }, 600_000);

  it('judges in the box what the agent left in the checkout, at the paths its context names: its new file in, the ignored install out', async ctx => {
    if (!built) ctx.skip();
    const cwd = withDeps();
    const w: Workflow = {
      name: 'xp', brief: briefs, sandbox: () => ({ ...box, outside: true }),
      steps: [{ name: 'ready', agent: 'toy', context: c => `Write ${join(c, 'made.txt')}.`, gate: c => gateOf([row('check', projectRun(c, `test -f made.txt && ${CHECK}`).code)]) }],
    };
    const r = await drive(w, cwd, (_label, prompt) => { writeFileSync(/Write (\S+)\./.exec(readFileSync(prompt, 'utf-8'))![1], 'x\n'); });
    expect(r).toEqual({ done: true });
    expect(git(cwd, 'show', '--name-only', '--format=', 'HEAD').split('\n')).toContain('made.txt');
  }, 600_000);

  it('fails a gate whose box command rewrites a tracked file, naming it alone: a new file and the ignored install written freely', async ctx => {
    if (!built) ctx.skip();
    const cwd = withDeps();
    const w: Workflow = { ...gated({ ...box, outside: true }), steps: [{ name: 'ready', gate: c => gateOf([row('format', projectRun(c, 'echo formatted > brief/01-x.md; echo x > stray.txt; mkdir -p deps; echo y > deps/built').code)]) }] };
    expect(await runStep(w, cwd)).toEqual({ halt: expect.stringMatching(/^ready FAIL: gate wrote: brief\/01-x\.md changed by/) as unknown });
    expect(git(cwd, 'log', '--format=%s')).toBe('ignore deps\nbase');
  }, 600_000);

  it('fails a doctor row at the doctor that the real run\'s box would fail: the ignored install is not there', async ctx => {
    if (!built) ctx.skip();
    const cwd = withDeps();
    const r = await runStep(gated({ ...box, outside: true }, c => [row('needs', projectRun(c, 'test -e deps/tool').code)]), cwd);
    expect(r).toEqual({ halt: 'doctor FAIL: needs: needs failed' });
  }, 600_000);

  it('runs each drive\'s doctor on a fresh home: a cache one drive left is gone at the next start', async ctx => {
    if (!built) ctx.skip();
    const cwd = withDeps();
    const w = gated({ ...box, outside: true }, c => [row('needs', projectRun(c, 'test ! -e "$HOME/cache" && touch "$HOME/cache"').code)]);
    expect(await runStep(w, cwd)).toEqual({ done: true });
    // The box went at done; the next brief starts it again.
    writeFileSync(join(cwd, 'brief', '02-y.md'), '# y\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-qm', 'a second brief');
    expect(await runStep(w, cwd)).toEqual({ done: true });
  }, 600_000);
});
