import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { edited, repo, git, toyBrief } from './helpers/repo.js';
import { dispatchTranscript } from './helpers/transcript.js';
import { tempDir } from './helpers/temp-dir.js';
import { artifactChecks, pendingHandout, recordHandout } from '../src/artifacts.js';
import { appendRow, lastHalt, rows } from '../src/history.js';
import { stopGate } from '../src/main.js';
import { promptDir, scratchDir } from '../src/scratch.js';
import { runStep } from '../src/step.js';
import { gateOf, type Workflow } from '../src/workflow.js';

const w: Workflow = {
  name: 'xp', brief: toyBrief('work'),
  steps: [
    { name: 'ready', gate: () => gateOf([]) },
    { name: 'work', agent: 'toy-worker', context: () => 'Write out.txt.', gate: cwd => gateOf([{ id: 'out', status: existsSync(join(cwd, 'out.txt')) ? 'PASS' : 'FAIL', message: 'out.txt missing' }]) },
  ],
};

describe('the hand-out record is a git object of the checkout', () => {
  it('stands when the scratch folder is removed, and a handout.json written there is no hand-out', async () => {
    const cwd = repo();
    await runStep(w, cwd);
    rmSync(scratchDir(cwd), { recursive: true, force: true });
    expect(pendingHandout(cwd)).toMatchObject({ step: 'work', passed: [] });
    writeFileSync(join(scratchDir(cwd), 'handout.json'), JSON.stringify({ ...pendingHandout(cwd), passed: ['work'] }));
    expect(await runStep(w, edited(cwd), { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: out: out\.txt missing \(checks out\)(?: \(tree \w+\))?$/);
  });

  it("an older engine's record, which names no workflow, stays pending and is any workflow's: an update mid-hand-out verifies it", async () => {
    const cwd = repo();
    await runStep(w, cwd);
    const { workflow, ...older } = pendingHandout(cwd)!;
    expect(workflow).toBe('xp');
    git(cwd, 'update-ref', 'refs/worktree/xp/handout', execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd, input: JSON.stringify(older), encoding: 'utf-8' }).trim());
    expect(pendingHandout(cwd)).toMatchObject({ step: 'work' });
    expect(await runStep(w, edited(cwd), { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
  });

  it('is read back whole when the gate history it carries is over a megabyte', async () => {
    const cwd = repo();
    mkdirSync(join(cwd, '.xp'), { recursive: true });
    writeFileSync(join(cwd, '.xp', '.gate-history'), `2026-10-29T19:49:17.846Z demo FAIL: replay: ${'x'.repeat(1_500_000)}\n`);
    await runStep(w, cwd);
    expect(pendingHandout(cwd)?.step).toBe('work');
    expect(await runStep(w, edited(cwd), { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
  });

  it('is the worktree\'s own: a hand-out in the main checkout is none in its worktree', async () => {
    const cwd = repo();
    await runStep(w, cwd);
    const wt = join(tempDir('xp-wt-'), 'wt');
    git(cwd, 'worktree', 'add', '-q', '--detach', wt, 'HEAD');
    expect(pendingHandout(wt)).toBeUndefined();
    expect(pendingHandout(cwd)?.step).toBe('work');
  });

  it('is found by the Stop hook through the prompt file\'s checkout, and a forged pointer only passes the agent', async () => {
    const cwd = repo();
    const r = await runStep(w, cwd) as { promptFile: string };
    const transcript = dispatchTranscript(r.promptFile);
    const stop = (): Promise<{ code: number; stderr: string }> => stopGate(w, JSON.stringify({ agent_transcript_path: transcript }));
    edited(cwd);
    expect(await stop()).toEqual({ code: 2, stderr: 'out: out.txt missing' });
    writeFileSync(join(promptDir(cwd), 'cwd'), tempDir('xp-elsewhere-'));
    expect(await stop()).toEqual({ code: 0, stderr: '' });
    expect(await runStep(w, edited(cwd), { verify: true })).toMatchObject({ step: 'work', attempt: 2 });
  });

  it("keeps the engine's own HALT row a play wrote while a sibling part works: its Stop hook's check takes out none", async () => {
    const cwd = repo();
    recordHandout(w, cwd, 'draft', { brief: join(cwd, 'brief', '01-x.md'), dispatched: [{ label: 'draft/a' }, { label: 'draft/b' }] });
    appendRow(cwd, 'draft/b', 'HALT', 'draft/b on codex: login red');
    expect(artifactChecks(w, cwd)).toEqual([]);
    expect(rows(cwd).at(-1)).toMatch(/ draft\/b HALT: draft\/b on codex: login red$/);
    expect(lastHalt(cwd)).toBeDefined();
  });
});
