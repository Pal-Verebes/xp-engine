import { describe, it, expect } from 'vitest';
import { chmodSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { folder, project, subjects, HI, HI_FILES } from './helpers/folder.js';
import { git } from './helpers/repo.js';
import { tempDir } from './helpers/temp-dir.js';
import { folderCheck } from '../src/folder-check.js';
import { loadHarnesses, resetHarnesses } from '../src/own-harness.js';
import { mkdirSync } from 'node:fs';

const AGENT = { agent: 'xp-engine:agent' };
const failed = (checks: { id: string; status: string; message: string }[]) => checks.filter(c => c.status === 'FAIL').map(c => `${c.id}: ${c.message}`);

describe('folderCheck', () => {
  it('passes a sound folder: the shape, its files, and every agent gate red on the tree as it is', async () => {
    const checks = await folderCheck(folder(HI, HI_FILES), project(), AGENT);
    expect(checks.map(c => c.id)).toEqual(['names', 'parts', 'gate', 'context', 'prompts', 'gates', 'harness', 'trust draft']);
    expect(failed(checks)).toEqual([]);
    // Red with its words: a gate may be red for another reason than the work still to do.
    expect(checks.at(-1)).toEqual({ id: 'trust draft', status: 'PASS', message: 'red before the work: draft: answer: 01-hi.answer.md missing' });
  });

  it('passes a folder whose first step has an agent: its doctor is the readiness check, and the gate is red before the agent works', async () => {
    expect(failed(await folderCheck(folder({ ...HI, steps: HI.steps.slice(1) }, HI_FILES), project(), AGENT))).toEqual([]);
  });

  it('names a missing prompt, a gate that is not executable and an unknown harness, and runs no gate then', async () => {
    const spec = { ...HI, steps: [HI.steps[0], { ...HI.steps[1], prompt: 'prompts/none.md', harness: 'nope' }] };
    const dir = folder(spec, HI_FILES);
    chmodSync(join(dir, 'gates', 'has-answer'), 0o644);
    expect(failed(await folderCheck(dir, project(), AGENT))).toEqual([
      'prompts: missing: prompts/none.md',
      // Windows has no mode bits: Git's sh runs a gate by its shebang.
      ...(process.platform === 'win32' ? [] : ['gates: not executable: has-answer']),
      'harness: unknown: draft: nope; one of claude, codex, opencode',
    ]);
  });

  it('knows a project harness by name', async () => {
    const cwd = project();
    mkdirSync(join(cwd, '.xp-engine', 'harnesses'), { recursive: true });
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), "export default { models: {}, preamble: () => '', command: () => ['mine'], sandbox: { hosts: [], env: [], login: [], home: () => {}, clean: () => {} } };\n");
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'mine');
    resetHarnesses();
    await loadHarnesses(cwd);
    try {
      const mine = { ...HI, steps: [HI.steps[0], { ...HI.steps[1], harness: 'mine' }] };
      expect(failed(await folderCheck(folder(mine, HI_FILES), cwd, AGENT))).toEqual([]);
      const other = { ...HI, steps: [HI.steps[0], { ...HI.steps[1], harness: 'other' }] };
      expect(failed(await folderCheck(folder(other, HI_FILES), cwd, AGENT))).toEqual(['harness: unknown: draft: other; one of claude, codex, opencode, mine']);
    } finally { resetHarnesses(); }
  });

  it('runs the gates in a project without a commit, or without git: one that verifies nothing is named there too', async () => {
    const dir = folder({ name: 'hi', briefs: 'briefs', steps: [{ name: 'draft', prompt: 'p.md', gate: 'true' }] }, { 'p.md': 'x' });
    const [bare, fresh] = [tempDir('xp-engine-nogit-'), tempDir('xp-engine-fresh-')];
    git(fresh, 'init', '-q');
    for (const cwd of [bare, fresh]) expect(failed(await folderCheck(dir, cwd, AGENT))).toEqual(['trust draft: the gate passes before the agent works: it verifies nothing']);
  });

  it('fails trust when an agent gate cannot start', async () => {
    const typo = { ...HI, steps: [HI.steps[0], { name: 'draft', prompt: 'prompts/draft.md', gate: 'has-answr' }] };
    expect(failed(await folderCheck(folder(typo, HI_FILES), project(), AGENT))).toEqual([expect.stringMatching(/^trust draft: a command could not start: has-answr: exit 127: .*not found; this machine lacks it$/)]);
  });

  it('fails trust when an agent gate already passes, unless a fallback makes that the known-good path', async () => {
    const lax = { ...HI, steps: [HI.steps[0], { name: 'draft', prompt: 'prompts/draft.md', gate: 'true' }] };
    expect(failed(await folderCheck(folder(lax, HI_FILES), project(), AGENT))).toEqual(['trust draft: the gate passes before the agent works: it verifies nothing']);
    const healed = { ...lax, steps: [lax.steps[0], { ...lax.steps[1], fallback: 'true' }] };
    expect(failed(await folderCheck(folder(healed, HI_FILES), project(), AGENT))).toEqual([]);
  });

  it('answers one row for a workflow.json it cannot read', async () => {
    const bad = tempDir('xp-engine-bad-');
    writeFileSync(join(bad, 'workflow.json'), '{ nope');
    const checks = await folderCheck(bad, project(), AGENT);
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ id: 'workflow.json', status: 'FAIL' });
  });

  it('drives nothing and commits nothing', async () => {
    const cwd = project();
    await folderCheck(folder(HI, HI_FILES), cwd, AGENT);
    expect(subjects(cwd)).toBe('briefs');
    expect(git(cwd, 'status', '--porcelain')).toBe('');
  });

  it('answers one row, no stack trace, for steps it cannot read', async () => {
    for (const steps of [[null], [{ name: 'x', prompt: 7, gate: 'true' }], [{ name: 'x', parts: 'ab' }]]) {
      const checks = await folderCheck(folder({ ...HI, steps }), project(), AGENT);
      expect(checks).toEqual([{ id: 'workflow.json', status: 'FAIL', message: expect.any(String) }]);
    }
  });

  it('names a gate that is a dangling link as not executable', async () => {
    const dir = folder(HI, HI_FILES);
    symlinkSync(join(dir, 'nowhere'), join(dir, 'gates', 'gone'), 'junction');
    expect(failed(await folderCheck(dir, project(), AGENT))).toEqual(['gates: not executable: gone']);
  });
});
