// The box's `.git` is read-only on a real runtime: an agent's commit and an exclude edit fail in the main box and in the overlay throwaway box, HEAD stays the checkout's (podman only).
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repo, toyBrief } from './helpers/repo.js';
import { tempDir } from './helpers/temp-dir.js';
import { ensureImage, run, startSandbox, stopSandbox } from '../src/sandbox.js';
import { runStep } from '../src/step.js';
import { headRepo } from '../src/workspace.js';
import { gateOf, type Sandbox, type Workflow } from '../src/workflow.js';

const BASE = 'docker.io/library/node:22-slim';
const present = spawnSync('podman', ['image', 'exists', BASE]).status === 0;
// A small image with git, standing in for the stock one (minutes to build).
const build = tempDir('xp-git-image-');
writeFileSync(join(build, 'Containerfile'), `FROM ${BASE}\nRUN apt-get update -qq && apt-get install -y -qq git >/dev/null && rm -rf /var/lib/apt/lists/*\n`);
const box: Sandbox = { image: 'localhost/xp-engine-test-git:1', build };
const boxed: Workflow = {
  name: 'xp', brief: toyBrief('work'), sandbox: () => box,
  steps: [{ name: 'ready', gate: () => gateOf([]) }, { name: 'work', agent: 'toy', context: () => 'Work.', gate: () => gateOf([]) }],
};
// An agent's three tries at git's state, each printed with its exit: a commit, an add, an exclude edit; then HEAD.
const TRIES = `git -c user.name=a -c user.email=a@a commit -q --allow-empty -m agent; echo "commit=$?"; git add -A; echo "add=$?"; sh -c 'echo x >> .git/info/exclude' 2>/dev/null; echo "exclude=$?"; git rev-parse HEAD`;

const home = process.env.HOME;
let built = false;
beforeAll(() => {
  process.env.HOME = tempDir('xp-home-');
  built = present && ensureImage('podman', box, tempDir('xp-img-')).error === null;
}, 600_000);
afterAll(() => { if (home === undefined) delete process.env.HOME; else process.env.HOME = home; });

describe.skipIf(!present)('the box\'s .git on podman', () => {
  it('refuses an agent\'s commit, add and exclude edit in the main box: HEAD and the head repository stay the engine\'s', async ctx => {
    if (!built) ctx.skip();
    const cwd = repo();
    const head = git(cwd, 'rev-parse', 'HEAD');
    startSandbox(boxed, cwd, tempDir('xp-plugin-'));
    try {
      await runStep(boxed, cwd);
      const r = run(cwd, ['sh', '-c', TRIES]);
      expect(r.stdout).toMatch(/commit=[1-9]/);
      expect(r.stdout).toMatch(/add=[1-9]/);
      expect(r.stdout).toMatch(/exclude=[1-9]/);
      expect(r.stdout?.trim().split('\n').at(-1)).toBe(execFileSync('git', ['--git-dir', headRepo(cwd), 'rev-parse', 'HEAD'], { encoding: 'utf-8' }).trim());
      expect(execFileSync('git', ['--git-dir', headRepo(cwd), 'log', '--format=%s', '-1'], { encoding: 'utf-8' }).trim()).not.toBe('agent');
      expect(readFileSync(join(headRepo(cwd), 'info', 'exclude'), 'utf-8')).not.toMatch(/^x$/m);
      expect(head).not.toBe('');
    } finally { stopSandbox(cwd); }
  }, 300_000);
});
