import { afterEach, describe, it, expect, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { commit, edited, repo, git, toyBrief } from './helpers/repo.js';
import { tempDir } from './helpers/temp-dir.js';
import { dispatchTranscript } from './helpers/transcript.js';
import { appendRow, consecutiveFails, fallbackDue, parseRow, rows } from '../src/history.js';
import { stopGate } from '../src/main.js';
import { noteTranscript, pendingHandout, transcriptOf, workTree } from '../src/artifacts.js';
import { agentDir, promptDir, promptPath, scratchDir } from '../src/scratch.js';
import { drive, runStep } from '../src/step.js';
import { runPart } from '../src/parts.js';
import { check, gateOf, type Gate, type Workflow } from '../src/workflow.js';
import { appendUsageRow, readUsageRows, tokensOf } from '../src/usage.js';

// A two-step toy: a deterministic check, then an agent step whose gate wants a file the "agent" writes.
const toy = (checkPass = true): Workflow => ({
  name: 'xp',
  brief: toyBrief('work'),
  steps: [
    { name: 'check', gate: () => gateOf([{ id: 'sections', status: checkPass ? 'PASS' : 'FAIL', message: checkPass ? '' : 'no Goal' }]) },
    {
      name: 'work', agent: 'toy-worker', model: 'haiku',
      context: (cwd, brief) => `Write ${cwd}/out.txt for ${brief}.`,
      gate: cwd => gateOf([{ id: 'out', status: existsSync(join(cwd, 'out.txt')) ? 'PASS' : 'FAIL', message: existsSync(join(cwd, 'out.txt')) ? '' : 'out.txt missing' }]),
    },
  ],
});

// A one-call sonnet transcript of `tokens` input tokens.
function transcript(dir: string, tokens: number): string {
  const path = join(dir, `agent-${tokens}.jsonl`);
  writeFileSync(path, JSON.stringify({ type: 'assistant', timestamp: '2026-10-06T10:00:00.000Z', message: { id: 'm', model: 'claude-sonnet-5', usage: { input_tokens: tokens } } }) + '\n');
  return path;
}

// A usage row, as a stop's bookkeeping writes it: it changes the tree, never the work tree.
// A row an agent appends to the audit log itself: the engine's writer records a HALT as its own.
const forge = (cwd: string, row: string): void => appendFileSync(join(cwd, '.xp', '.gate-history'), `2026-12-10T00:00:00.000Z ${row}\n`);

const spent = (cwd: string): void => appendUsageRow(cwd, { ts: new Date().toISOString(), brief: '01-x', step: 'work', status: 'FAIL', model: 'claude-sonnet-5', input: 1, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, durationMs: 1 });

describe('xp step', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lands a deterministic step, then hands out the agent step with a prompt file', async () => {
    const cwd = repo();
    const r = await runStep(toy(), cwd);
    expect(r).toMatchObject({ step: 'work', agent: 'toy-worker', model: 'haiku', attempt: 0, promptFile: expect.stringMatching(/prompt-work\.txt$/) });
    expect(git(cwd, 'log', '--format=%s')).toBe('xp [01-x]: check\nbase');
    const prompt = readFileSync((r as { promptFile: string }).promptFile, 'utf-8');
    expect(prompt).toContain(`Write ${cwd}/out.txt for ${join(cwd, 'brief', '01-x.md')}.`);
    expect(prompt).toContain('GENERAL RULES');
    expect(prompt).not.toContain('PREVIOUS ATTEMPT');
    expect(rows(cwd).map(r => r.split(' ').slice(1).join(' '))).toEqual(['check PASS']);
  });

  it('verifies the agent step: FAIL re-hands it out with the failure in the prompt; PASS commits and is done', async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    const again = await runStep(toy(), edited(cwd), { verify: true });
    expect(again).toMatchObject({ step: 'work', attempt: 1 });
    expect(readFileSync((again as { promptFile: string }).promptFile, 'utf-8')).toMatch(/PREVIOUS ATTEMPT[\s\S]*out: out\.txt missing/);
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    expect(await runStep(toy(), cwd, { verify: true })).toEqual({ done: true });
    expect(git(cwd, 'log', '--format=%s')).toBe('xp [01-x]: work\nxp [01-x]: check\nbase');
    expect(git(cwd, 'status', '--porcelain')).toBe('');
  });

  it('escalates after three failures, falls back after six, and halts only without a fallback', async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    for (let i = 0; i < 2; i++) await runStep(toy(), edited(cwd), { verify: true });
    const fourth = await runStep(toy(), edited(cwd), { verify: true });
    expect(fourth).toMatchObject({ step: 'work', attempt: 3, model: 'opus' });
    const prompt = readFileSync((fourth as { promptFile: string }).promptFile, 'utf-8');
    expect(prompt).toMatch(/EVERY ATTEMPT BELOW FAILED[\s\S]*root cause/i);
    expect(prompt.match(/out: out\.txt missing/g)).toHaveLength(3);
    for (let i = 0; i < 2; i++) await runStep(toy(), edited(cwd), { verify: true });
    expect(await runStep(toy(), edited(cwd), { verify: true })).toEqual({ halt: 'work spent its tries and has no fallback; last: out: out.txt missing: fix it in the checkout and start again; the gate is read first, on your files' });
    const healed = repo();
    const w = toy();
    w.steps[1].fallback = dir => { writeFileSync(join(dir, 'out.txt'), 'fallback'); };
    await runStep(w, healed);
    for (let i = 0; i < 5; i++) await runStep(w, edited(healed), { verify: true });
    expect(await runStep(w, edited(healed), { verify: true })).toEqual({ done: true });
    expect(rows(healed).at(-1)).toMatch(/ work PASS: fallback$/);
    expect(git(healed, 'log', '--format=%s')).toBe('xp [01-x]: work\nxp [01-x]: check\nbase');
  });

  it('counts a hook-then-verify round as one tier: three hook failures then the verify hands out attempt 3 on the escalation model', async () => {
    const cwd = repo();
    const handed = await runStep(toy(), cwd) as { promptFile: string };
    const input = JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.promptFile, [{ type: 'assistant', timestamp: '2026-10-06T10:00:00.000Z', message: { id: 'm', model: 'claude-sonnet-5', usage: { input_tokens: 1 } } }]) });
    const codes = [];
    for (let i = 0; i < 3; i++) {
      edited(cwd);
      codes.push((await stopGate(toy(), input)).code);
    }
    expect(codes).toEqual([2, 2, 0]);
    const r = await runStep(toy(), cwd, { verify: true });
    expect(r).toMatchObject({ step: 'work', attempt: 3, model: 'opus' });
    expect(rows(cwd).filter(x => x.includes(' work FAIL'))).toHaveLength(3);
    expect(rows(cwd)[0]).toMatch(/ check PASS$/);
    const prompt = readFileSync((r as { promptFile: string }).promptFile, 'utf-8');
    expect(prompt).toContain('EVERY ATTEMPT BELOW FAILED THE GATE');
    expect(prompt.match(/out: out\.txt missing/g)).toHaveLength(3);
  });

  it('does not escalate on a stop that changed nothing since the last', async () => {
    const cwd = repo();
    const handed = await runStep(toy(), cwd) as { promptFile: string };
    edited(cwd);
    const input = JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.promptFile, [{ type: 'assistant', timestamp: '2026-10-06T10:00:00.000Z', message: { id: 'm', model: 'claude-sonnet-5', usage: { input_tokens: 1 } } }]) });
    for (let i = 0; i < 3; i++) {
      spent(cwd);
      expect((await stopGate(toy(), input)).code).toBe(2);
    }
    expect(readUsageRows(cwd)).toHaveLength(4);
    expect(await runStep(toy(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 2, model: 'haiku' });
  });

  it('reaches the fallback after three tries that leave the tree as the step found it, the last on the escalation model', async () => {
    const cwd = repo();
    const w = toy();
    w.steps[1].fallback = () => { throw new Error('declines: nothing to do'); };
    const models = [(await runStep(w, cwd) as { model: string }).model];
    for (let i = 0; i < 2; i++) models.push((await runStep(w, cwd, { verify: true }) as { model: string }).model);
    expect(models).toEqual(['haiku', 'haiku', 'opus']);
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: 'work spent its tries and its fallback failed too; last: out: out.txt missing; fallback: declines: nothing to do: fix it in the checkout and start again; the gate is read first, on your files' });
    expect(rows(cwd).filter(x => / work FAIL: out/.test(x))).toHaveLength(3);
  });

  it('lands a fallback its gate passed as a fallback round: the landing verify judges it in that round too, fallbackDue still true', async () => {
    const cwd = repo();
    const w = toy();
    const fellBack = (dir: string): boolean => existsSync(join(dir, 'out.txt')) && readFileSync(join(dir, 'out.txt'), 'utf-8') === 'fallback';
    w.steps[1].gate = dir => gateOf([check('out', !(fellBack(dir) && fallbackDue(dir, 'work')) ? 'out.txt is no fallback\'s, or judged outside its round' : null)]);
    w.steps[1].fallback = dir => { writeFileSync(join(dir, 'out.txt'), 'fallback'); };
    expect(await drive(w, cwd, () => undefined)).toEqual({ done: true });
    expect(rows(cwd).at(-1)).toMatch(/ work PASS: fallback$/);
    expect(git(cwd, 'log', '-1', '--format=%s')).toBe('xp [01-x]: work');
    expect(fallbackDue(cwd, 'work')).toBe(false);
  });

  it('counts an untouched stop once', async () => {
    const cwd = repo();
    const w = toy();
    w.steps[1].fallback = dir => { writeFileSync(join(dir, 'out.txt'), 'fallback'); };
    const handed = await runStep(w, cwd) as { promptFile: string };
    const stop = async (promptFile: string): Promise<number> => (await stopGate(w, JSON.stringify({ agent_transcript_path: dispatchTranscript(promptFile, [{ type: 'assistant', timestamp: '2026-10-06T10:00:00.000Z', message: { id: 'm', model: 'claude-sonnet-5', usage: { input_tokens: 1 } } }]) }))).code;
    expect([await stop(handed.promptFile), await stop(handed.promptFile)]).toEqual([2, 0]);
    const second = await runStep(w, cwd, { verify: true }) as { promptFile: string };
    expect(second).toMatchObject({ step: 'work', attempt: 4, model: 'opus' });
    expect(await stop(second.promptFile)).toBe(0);
    expect(await runStep(w, cwd, { verify: true })).toEqual({ done: true });
    expect(rows(cwd).filter(x => / work FAIL/.test(x))).toHaveLength(3);
    expect(rows(cwd).at(-1)).toMatch(/ work PASS: fallback$/);
  });

  it('tags a FAIL row with the tree the agent left, read once before the gate: the tier test and the row agree whatever the gate rewrites', async () => {
    const cwd = repo();
    writeFileSync(join(cwd, 'tracked.txt'), 'a\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'tracked');
    const w = toy();
    w.steps[1].gate = dir => { writeFileSync(join(dir, 'tracked.txt'), 'rewritten by the gate\n'); return gateOf([{ id: 'out', status: 'FAIL', message: 'no' }]); };
    const handed = await runStep(w, cwd) as { promptFile: string };
    const input = JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.promptFile, [{ type: 'assistant', timestamp: '2026-10-06T10:00:00.000Z', message: { id: 'm', model: 'claude-sonnet-5', usage: { input_tokens: 1 } } }]) });
    const left = workTree(cwd);
    expect((await stopGate(w, input)).code).toBe(2);
    expect(rows(cwd).at(-1)).toContain(`(tree ${left})`);
    expect(workTree(cwd)).not.toBe(left);
  });

  it('forgets the start tree when the person reverts the log after a halt', async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    const start = pendingHandout(cwd)?.tree;
    for (let i = 0; i < 6; i++) await runStep(toy(), edited(cwd), { verify: true });
    expect(rows(cwd).at(-1)).toMatch(/ 01-x HALT: /);
    git(cwd, 'restore', '.');
    await runStep(toy(), cwd);
    expect(pendingHandout(cwd)?.tree).not.toBe(start);
    expect(pendingHandout(cwd)?.tree).toBe(workTree(cwd));
  });

  it('lands an agent step whose skip says nothing to do like a deterministic step, without a hand-out', async () => {
    const withSkip = (skip: boolean): Workflow => {
      const w = toy();
      w.steps.splice(1, 0, { name: 'maybe', agent: 'toy-maybe', context: () => 'x', gate: () => gateOf([]), skip: () => skip });
      return w;
    };
    const skipped = repo();
    expect(await runStep(withSkip(true), skipped)).toMatchObject({ step: 'work', agent: 'toy-worker' });
    expect(git(skipped, 'log', '--format=%s')).toBe('xp [01-x]: maybe\nxp [01-x]: check\nbase');
    const kept = repo();
    expect(await runStep(withSkip(false), kept)).toMatchObject({ step: 'maybe', agent: 'toy-maybe' });
  });

  // The step's skip turns true once its outcome is partly there: a draft, before the out.txt its gate wants.
  const drafting = (): Workflow => { const w = toy(); w.steps[1].skip = cwd => existsSync(join(cwd, 'draft.txt')); return w; };

  it('retries a failed try whose skip turned true: a step handed out is an agent step until it lands', async () => {
    const cwd = repo();
    await runStep(drafting(), cwd);
    writeFileSync(join(cwd, 'draft.txt'), 'x\n');
    expect(await runStep(drafting(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
  });

  it("drops a halted hand-out its step no longer needs: a landing outlives no record", async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    for (let i = 0; i < 6; i++) await runStep(toy(), edited(cwd), { verify: true });
    expect(rows(cwd).at(-1)).toMatch(/ 01-x HALT: /);
    // After the halt the person makes the step deterministic: it lands without its hand-out.
    const w = toy();
    w.steps[1] = { name: 'work', gate: () => gateOf([]) };
    expect(await runStep(w, cwd)).toEqual({ done: true });
    expect(pendingHandout(cwd)).toBeUndefined();
  });

  it('lands a step whose skip turned true under its hand-out only through a verify, which clears the record', async () => {
    const cwd = repo();
    await runStep(drafting(), cwd);
    writeFileSync(join(cwd, 'draft.txt'), 'x\n');
    writeFileSync(join(cwd, 'out.txt'), 'x\n');
    expect(await runStep(drafting(), cwd)).toMatchObject({ step: 'work' });
    expect(await runStep(drafting(), cwd, { verify: true })).toEqual({ done: true });
    expect(pendingHandout(cwd)).toBeUndefined();
    expect(git(cwd, 'log', '--format=%s')).toBe('xp [01-x]: work\nxp [01-x]: check\nbase');
  });

  it('halts on a failing deterministic step without dispatching, the halt its one row', async () => {
    const bad = repo();
    expect(await runStep(toy(false), bad)).toEqual({ halt: 'check FAIL: sections: no Goal' });
    expect(git(bad, 'log', '--format=%s')).toBe('base');
    expect(rows(bad).map(r => r.split(' ').slice(1).join(' '))).toEqual(['01-x HALT: check FAIL: sections: no Goal']);
  });

  it.each(['--skip-worktree', '--assume-unchanged'])('fails the verify naming a tracked file hidden from the index (%s)', async (flag) => {
    const cwd = repo();
    writeFileSync(join(cwd, 'keep.txt'), 'k\n');
    git(cwd, 'add', 'keep.txt');
    git(cwd, 'commit', '-q', '-m', 'keep');
    await runStep(toy(), cwd);
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    git(cwd, 'update-index', flag, 'keep.txt');
    expect(await runStep(toy(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(rows(cwd).at(-1)).toMatch(/work FAIL: artifacts: hidden index entries \(skip-worktree or assume-unchanged\): keep\.txt \(checks artifacts\)(?: \(tree \w+\))?$/);
  });

  it('verifies an agent step in a repo whose file list exceeds 1 MB', async () => {
    const cwd = repo();
    const deep = join(cwd, ...['a', 'b', 'c'].map(c => c.repeat(240)));
    mkdirSync(deep, { recursive: true });
    for (let i = 0; i < 1400; i++) writeFileSync(join(deep, `${String(i).padStart(4, '0')}-${'f'.repeat(70)}.txt`), '');
    git(cwd, 'add', '-A');
    commit(cwd, 'many');
    await runStep(toy(), cwd);
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    expect(await runStep(toy(), cwd, { verify: true })).toEqual({ done: true });
  });

  it('halts on a brief whose every step landed before: done is no brief left', async () => {
    const cwd = repo();
    const w: Workflow = { name: 'xp', brief: c => join(c, 'brief', '01-x.md'), steps: [{ name: 'check', gate: () => gateOf([]) }] };
    git(cwd, 'commit', '-q', '--allow-empty', '-m', 'xp [01-x]: check');
    expect(await drive(w, cwd, () => undefined)).toEqual({ halt: '01-x: every step landed before: name the brief anew' });
  });

  it('halts when the workflow has no brief', async () => {
    const cwd = repo();
    expect(await runStep({ ...toy(), brief: () => null }, cwd)).toEqual({ halt: 'nothing to do: no brief' });
  });

  it('a checkout copied while a step is handed out names its own files: the copy reads and restores its own brief, never the original\'s', async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    const copy = join(tempDir('xp-copied-'), 'copy');
    execFileSync('cp', ['-a', cwd, copy]);
    expect(JSON.stringify(pendingHandout(copy))).not.toContain(cwd);
    appendFileSync(join(cwd, 'brief', '01-x.md'), 'the original\'s own edit\n');
    writeFileSync(join(copy, 'out.txt'), 'done\n');
    appendFileSync(join(copy, 'brief', '01-x.md'), 'tampered\n');
    expect(await runStep(toy(), copy, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(rows(copy).at(-1)).toMatch(/work FAIL: artifacts: brief\/01-x\.md changed since hand-out: restored/);
    expect(readFileSync(join(copy, 'brief', '01-x.md'), 'utf-8')).toBe('# x\n');
    expect(readFileSync(join(cwd, 'brief', '01-x.md'), 'utf-8')).toBe('# x\nthe original\'s own edit\n');
    rmSync(cwd, { recursive: true, force: true });
    expect(await runStep(toy(), copy, { verify: true })).toEqual({ done: true });
    expect(existsSync(cwd)).toBe(false);
  });

  it('fails the verify on a brief changed since hand-out, restoring it, and on a rewritten gate history', async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    appendFileSync(join(cwd, 'brief', '01-x.md'), 'tampered\n');
    expect(await runStep(toy(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(rows(cwd).at(-1)).toMatch(/work FAIL: artifacts: brief\/01-x\.md changed since hand-out: restored \(checks artifacts\)(?: \(tree \w+\))?$/);
    expect(readFileSync(join(cwd, 'brief', '01-x.md'), 'utf-8')).toBe('# x\n');
    expect(await runStep(toy(), cwd, { verify: true })).toEqual({ done: true });
    const other = repo();
    await runStep(toy(), other);
    writeFileSync(join(other, '.xp', '.gate-history'), '');
    expect(await runStep(toy(), other, { verify: true })).toMatchObject({ step: 'work' });
    expect(rows(other).at(-1)).toMatch(/work FAIL: artifacts: \.xp\/\.gate-history rewritten since hand-out: restored \(checks artifacts\)(?: \(tree \w+\))?$/);
  });

  // A toy whose `work` lands before a `review`: a forged `work` subject would route past work's gate to review.
  const reviewed = (): Workflow => {
    const w = toy();
    w.brief = toyBrief('review');
    w.steps.push({ name: 'review', agent: 'toy-worker', context: () => 'Review.', gate: c => gateOf([{ id: 'rev', status: existsSync(join(c, 'rev.txt')) ? 'PASS' : 'FAIL', message: 'no rev' }]) });
    return w;
  };

  const MOVED = /^HEAD moved during work: commits are the engine's; set it back with git reset --soft \w+, or keep the commits with git update-ref -d refs\/worktree\/xp\/handout \(the step is handed out afresh on them; its tries, sessions and the agents' scratch carry on\), then start again$/;

  it("halts on an agent's commit during the hand-out, on every relaunch until HEAD is back: a forged landing subject routes past no gate", async () => {
    for (const leave of [[], ['checkout', '-q', '-b', 'other'], ['checkout', '-q', '--detach']]) {
      const cwd = repo();
      const w = reviewed();
      await runStep(w, cwd);
      const head = git(cwd, 'rev-parse', 'HEAD');
      if (leave.length) git(cwd, ...leave);
      writeFileSync(join(cwd, 'junk.txt'), 'unverified\n');
      git(cwd, 'add', '-A');
      commit(cwd, 'xp [01-x]: work');
      expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: expect.stringMatching(MOVED) });
      expect(await runStep(w, cwd)).toEqual({ halt: expect.stringMatching(MOVED) });
      expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: expect.stringMatching(MOVED) });
      expect(rows(cwd).filter(r => r.includes('HALT'))).toEqual([]);
      git(cwd, 'reset', '-q', '--soft', head);
      if (leave.length) git(cwd, 'checkout', '-q', '-');
      writeFileSync(join(cwd, 'out.txt'), 'done\n');
      expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'review' });
      expect(git(cwd, 'log', '--format=%s', '-3')).toBe('xp [01-x]: work\nxp [01-x]: check\nbase');
    }
  });

  it("never rewrites a person's pull during the hand-out: it halts, and dropping the hand-out keeps their commits and starts the step on them", async () => {
    const cwd = repo();
    const w = reviewed();
    await runStep(w, cwd);
    const upstream = tempDir('xp-upstream-');
    git(upstream, 'clone', '-q', cwd, '.');
    writeFileSync(join(upstream, 'theirs.txt'), 'theirs\n');
    git(upstream, 'add', '-A');
    git(upstream, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'upstream');
    git(cwd, 'pull', '-q', '--ff-only', upstream, 'HEAD');
    const pulled = git(cwd, 'rev-parse', 'HEAD');
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: expect.stringMatching(MOVED) });
    expect(git(cwd, 'rev-parse', 'HEAD')).toBe(pulled);
    git(cwd, 'update-ref', '-d', 'refs/worktree/xp/handout');
    expect(await runStep(w, cwd)).toMatchObject({ step: 'work', attempt: 0 });
    expect(git(cwd, 'log', '-1', '--format=%s')).toBe('upstream');
  });

  it('lets the agent end at its Stop hook when HEAD moved: no try spent, verify halts', async () => {
    const cwd = repo();
    const w = reviewed();
    const r = await runStep(w, cwd) as { promptFile: string };
    commit(cwd, 'xp [01-x]: work');
    expect(await stopGate(w, JSON.stringify({ agent_transcript_path: dispatchTranscript(r.promptFile) }))).toEqual({ code: 0, stderr: '' });
    expect(rows(cwd).filter(r => r.includes(' work '))).toEqual([]);
  });

  it("starts the step on a person's commit after a halt: a halt ends the hand-out's hold on HEAD, so its way out is followable", async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    for (let i = 0; i < 6; i++) await runStep(toy(), edited(cwd), { verify: true });
    expect(rows(cwd).at(-1)).toMatch(/ 01-x HALT: /);
    writeFileSync(join(cwd, 'notes.txt'), 'mine\n');
    git(cwd, 'add', '-A');
    commit(cwd, 'my fix');
    expect(await runStep(toy(), cwd)).toMatchObject({ step: 'work', attempt: 0 });
    expect(git(cwd, 'log', '-1', '--format=%s')).toBe('my fix');
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    expect(await runStep(toy(), cwd, { verify: true })).toEqual({ done: true });
  });

  it("sets back a brief the agents changed, so a fallback lands the brief as handed out", async () => {
    const cwd = repo();
    const w = toy();
    w.steps[1].fallback = dir => { writeFileSync(join(dir, 'out.txt'), 'fallback\n'); };
    await runStep(w, cwd);
    let r;
    for (let i = 0; i < 12; i++) {
      appendFileSync(join(cwd, 'brief', '01-x.md'), `tamper ${i}\n`);
      r = await runStep(w, cwd, { verify: true });
      if (!('step' in r)) break;
    }
    expect(r).toEqual({ done: true });
    expect(rows(cwd).filter(r => / work PASS/.test(r)).at(-1)).toMatch(/ work PASS: fallback$/);
    expect(git(cwd, 'show', 'HEAD:brief/01-x.md')).toBe('# x');
  });

  it('fails the verify when a PASS row was appended since hand-out', async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    appendRow(cwd, 'work', 'PASS');
    expect(await runStep(toy(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(parseRow(rows(cwd).at(-1) as string)).toMatchObject({ label: 'work', status: 'FAIL', detail: 'artifacts: .xp/.gate-history: a PASS or HALT row was appended since hand-out: taken out', checks: ['artifacts'] });
  });

  it("an agent's HALT row is tampering", async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    forge(cwd, '01-x HALT: made up');
    expect(await runStep(toy(), cwd, { verify: true })).toMatchObject({ step: 'work' });
    expect(parseRow(rows(cwd).at(-1) as string)).toMatchObject({ label: 'work', status: 'FAIL', detail: 'artifacts: .xp/.gate-history: a PASS or HALT row was appended since hand-out: taken out', checks: ['artifacts'] });
  });

  it("an agent's HALT row ending in CRLF is tampering too, and is taken out: the count goes on", async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    await runStep(toy(), edited(cwd), { verify: true });
    appendFileSync(join(cwd, '.xp', '.gate-history'), '2026-12-10T00:00:00.000Z 01-x HALT: y\r\n');
    expect(await runStep(toy(), edited(cwd), { verify: true })).toMatchObject({ step: 'work', attempt: 2 });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: artifacts: \.xp\/\.gate-history: a PASS or HALT row was appended since hand-out: taken out/);
    expect(rows(cwd).some(r => r.includes('HALT: y'))).toBe(false);
  });

  it("a forged HALT row shields no forged commit: the move still halts", async () => {
    const cwd = repo();
    const w = reviewed();
    await runStep(w, cwd);
    forge(cwd, '01-x HALT: made up');
    git(cwd, 'add', '-A');
    commit(cwd, 'xp [01-x]: work');
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: expect.stringMatching(MOVED) });
    expect(await runStep(w, cwd)).toEqual({ halt: expect.stringMatching(MOVED) });
  });

  it('an appended PASS or HALT row under a name with a space is tampering', async () => {
    for (const [label, status] of [['my step', 'PASS'], ['add login', 'HALT']] as const) {
      const cwd = repo();
      await runStep(toy(), cwd);
      writeFileSync(join(cwd, 'out.txt'), 'done\n');
      forge(cwd, `${label} ${status}: made up`);
      expect(await runStep(toy(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
      expect(rows(cwd).at(-1)).toMatch(/ work FAIL: artifacts: \.xp\/\.gate-history: a PASS or HALT row was appended since hand-out/);
    }
  });

  it('only routes on --verify with no pending hand-out: no FAIL row for an attempt no agent made', async () => {
    const fresh = repo();
    expect(await runStep(toy(), fresh, { verify: true })).toMatchObject({ step: 'work', attempt: 0 });
    expect(git(fresh, 'log', '--format=%s')).toBe('xp [01-x]: check\nbase');
    const landed = repo();
    commit(landed, 'xp [01-x]: check');
    expect(await runStep(toy(), landed, { verify: true })).toMatchObject({ step: 'work', attempt: 0 });
    expect(rows(landed).filter(r => r.includes(' FAIL'))).toEqual([]);
  });

  it('records the step, the label it dispatched and the brief relative to the checkout on the hand-out', async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    expect(pendingHandout(cwd)).toMatchObject({ step: 'work', dispatched: [{ label: 'work' }], started: [], passed: [], brief: { path: join('brief', '01-x.md') } });
  });

  it('records the transcript the Stop hook noted, one row per verify, written before the commit; a new hand-out starts without one', async () => {
    const cwd = repo();
    const dir = tempDir('xp-transcripts-');
    await runStep(toy(), cwd);
    noteTranscript(cwd, 'work', transcript(dir, 5));
    noteTranscript(cwd, 'work', transcript(dir, 5));
    await runStep(toy(), cwd, { verify: true });
    expect(readUsageRows(cwd)).toMatchObject([{ brief: '01-x', step: 'work', status: 'FAIL', model: 'claude-sonnet-5', input: 5 }]);
    expect(transcriptOf(cwd, 'work')).toBeUndefined();
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    noteTranscript(cwd, 'work', transcript(dir, 7));
    expect(await runStep(toy(), cwd, { verify: true })).toEqual({ done: true });
    expect(readUsageRows(cwd).map(r => [r.status, tokensOf(r)])).toEqual([['FAIL', 5], ['PASS', 7]]);
    expect(git(cwd, 'show', '--stat', '--format=', 'HEAD')).toContain('.xp/usage.tsv');
    expect(git(cwd, 'status', '--porcelain')).toBe('');
  });

  it('removes the step\'s prompt files when it lands, so the scratch folder holds only the current hand-out', async () => {
    const cwd = repo();
    const r = await runStep(toy(), cwd) as { promptFile: string };
    expect(existsSync(r.promptFile)).toBe(true);
    await runStep(toy(), cwd, { verify: true });
    expect(existsSync(r.promptFile)).toBe(true);
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    expect(await runStep(toy(), cwd, { verify: true })).toEqual({ done: true });
    expect(readdirSync(promptDir(cwd)).filter(f => f.startsWith('prompt-'))).toEqual([]);
  });

  it('records no usage when no hook noted a transcript, and counts an unknown model\'s tokens like any other', async () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const cwd = repo();
    await runStep(toy(), cwd);
    await runStep(toy(), cwd, { verify: true });
    expect(readUsageRows(cwd)).toEqual([]);
    expect(err).not.toHaveBeenCalled();
    const path = join(tempDir('xp-transcripts-'), 'agent-x.jsonl');
    writeFileSync(path, '{"type":"assistant","timestamp":"2026-10-06T10:00:00.000Z","message":{"id":"m","model":"something-else","usage":{"input_tokens":1}}}\n');
    noteTranscript(cwd, 'work', path);
    await runStep(toy(), cwd, { verify: true });
    expect(readUsageRows(cwd)).toEqual([expect.objectContaining({ step: 'work', status: 'FAIL', model: 'something-else', input: 1 })]);
    expect('usd' in readUsageRows(cwd)[0]).toBe(false);
    expect(err).not.toHaveBeenCalled();
  });
});

describe('heal', () => {
  it('lands a deterministic step after the fallback lands instead of handing it out', async () => {
    const cwd = repo();
    const w = { ...toy(), brief: toyBrief('final') };
    w.steps[1].fallback = dir => { writeFileSync(join(dir, 'out.txt'), 'fallback'); };
    w.steps.push({ name: 'final', gate: () => gateOf([{ id: 'final', status: 'PASS', message: '' }]) });
    await runStep(w, cwd);
    for (let i = 0; i < 5; i++) await runStep(w, edited(cwd), { verify: true });
    expect(await runStep(w, edited(cwd), { verify: true })).toEqual({ done: true });
    expect(rows(cwd).filter(r => / work PASS/.test(r)).at(-1)).toMatch(/ work PASS: fallback$/);
    expect(git(cwd, 'log', '--format=%s')).toBe('xp [01-x]: final\nxp [01-x]: work\nxp [01-x]: check\nbase');
  });
});

describe('a throwing gate', () => {
  const thrower = (): Workflow => {
    const w = toy();
    w.steps[1].gate = () => { throw new Error('boom'); };
    return w;
  };

  it('is a FAIL check: verify hands out attempt 1 and the hook blocks with a row', async () => {
    const cwd = repo();
    await runStep(thrower(), cwd);
    expect(await runStep(thrower(), edited(cwd), { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: gate: boom \(checks gate\)(?: \(tree \w+\))?$/);
    const before = rows(cwd).length;
    expect(await stopGate(thrower(), JSON.stringify({ agent_transcript_path: dispatchTranscript(promptPath(cwd, 'work')) }))).toEqual({ code: 2, stderr: 'gate: boom' });
    expect(rows(cwd)).toHaveLength(before + 1);
  });
});

describe('a throwing gate, the clock stepped back', () => {
  it('its FAIL row is the last row even when the clock steps back between hand-out and verify', async () => {
    const w = toy();
    w.steps[1].gate = () => { throw new Error('boom'); };
    const cwd = repo();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-10T00:00:01.000Z'));
      await runStep(w, cwd);
      vi.setSystemTime(new Date('2026-12-10T00:00:00.500Z'));
      expect(await runStep(w, edited(cwd), { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
      expect(rows(cwd).at(-1)).toMatch(/ work FAIL: gate: boom \(checks gate\)(?: \(tree \w+\))?$/);
    } finally { vi.useRealTimers(); }
  });
});

describe('drive', () => {
  it('runs a workflow to done with a function playing the agents, and to a halt when they do nothing', async () => {
    const cwd = repo();
    const played: string[] = [];
    const r = await drive(toy(), cwd, (step, promptFile, dir) => { played.push(`${step}:${promptFile.endsWith('prompt-work.txt')}`); writeFileSync(join(dir, 'out.txt'), 'x'); });
    expect(r).toEqual({ done: true });
    expect(played).toEqual(['work:true']);
    expect(await drive(toy(), repo(), () => undefined)).toMatchObject({ halt: expect.stringMatching(/^work spent its tries and has no fallback/) });
  });

  it("empties the agents' scratch when a step lands, the folder kept for the box's mount", async () => {
    const cwd = repo();
    const seen: string[][] = [];
    const out = (n: number) => (c: string): Gate => gateOf([{ id: 'out', status: existsSync(join(c, `${n}.txt`)) ? 'PASS' : 'FAIL', message: '' }]);
    const w: Workflow = { name: 'xp', brief: toyBrief('two'), steps: [{ name: 'one', agent: 'toy-worker', gate: out(1) }, { name: 'two', agent: 'toy-worker', gate: out(2) }] };
    const r = await drive(w, cwd, (step, _p, dir) => {
      seen.push(readdirSync(agentDir(dir)));
      mkdirSync(join(agentDir(dir), 'adversary', 'ro'), { recursive: true });
      writeFileSync(join(agentDir(dir), 'adversary', 'ro', '1.json'), '{}');
      chmodSync(join(agentDir(dir), 'adversary', 'ro'), 0o500);
      writeFileSync(join(dir, step === 'one' ? '1.txt' : '2.txt'), 'x');
    });
    expect(r).toEqual({ done: true });
    expect(seen).toEqual([[], []]);
    expect(readdirSync(agentDir(cwd))).toEqual([]);
  });
});

describe('artifacts, stage B', () => {
  it('restores a gate history the agent reset to HEAD and counts the attempt', async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    expect(await runStep(toy(), edited(cwd), { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    // Git leaves the hidden log alone, so the agent writes HEAD's text itself.
    git(cwd, 'checkout', '--', '.');
    expect(rows(cwd)).toHaveLength(2);
    writeFileSync(join(cwd, '.xp', '.gate-history'), `${git(cwd, 'show', 'HEAD:.xp/.gate-history')}\n`);
    expect(rows(cwd).map(r => r.split(' ').slice(1).join(' '))).toEqual(['check PASS']);
    expect(await runStep(toy(), edited(cwd), { verify: true })).toMatchObject({ step: 'work', attempt: 2 });
    expect(rows(cwd).map(r => parseRow(r)).map(p => [p?.label, p?.status, p?.detail])).toEqual([
      ['check', 'PASS', ''], ['work', 'FAIL', 'out: out.txt missing'], ['work', 'FAIL', 'artifacts: .xp/.gate-history rewritten since hand-out: restored'],
    ]);
  });

  it('writes no log through a link or over a directory the agent put in its place', async () => {
    for (const put of [(f: string, out: string) => symlinkSync(out, f), (f: string) => mkdirSync(f)]) {
      const cwd = repo();
      const out = join(tempDir('xp-out-'), 'log');
      await runStep(toy(), cwd);
      const was = readFileSync(join(cwd, '.xp', '.gate-history'), 'utf-8');
      writeFileSync(out, was);
      for (const f of ['.gate-history', 'usage.tsv']) { rmSync(join(cwd, '.xp', f), { force: true }); put(join(cwd, '.xp', f), out); }
      appendUsageRow(cwd, { ts: 't', brief: 'b', step: 's', status: 'PASS', model: 'm', input: 1, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, durationMs: 0 });
      expect(await runStep(toy(), edited(cwd), { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
      expect(readFileSync(out, 'utf-8')).toBe(was);
      expect(rows(cwd).map(r => parseRow(r)).map(p => [p?.label, p?.status, p?.detail])).toEqual([['check', 'PASS', ''], ['work', 'FAIL', 'artifacts: .xp/.gate-history rewritten since hand-out: restored']]);
      expect(readUsageRows(cwd)).toHaveLength(1);
    }
  });

  it('treats a hand-out record of another shape as no hand-out', async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    for (const shape of [{ step: 'work', head: 'old' }, { step: 'work', head: 'old', history: '' }]) {
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd, input: JSON.stringify(shape), encoding: 'utf-8' }).trim();
      git(cwd, 'update-ref', 'refs/worktree/xp/handout', blob);
      expect(pendingHandout(cwd)).toBeUndefined();
    }
    expect(await runStep(toy(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 0 });
    expect(rows(cwd).filter(r => r.includes(' FAIL'))).toEqual([]);
  });
});

describe('a throwing fallback', () => {
  it('is a FAIL row and a halt naming the agents\' last failure, then the fallback\'s', async () => {
    const cwd = repo();
    const w = toy();
    w.steps[1].fallback = () => { throw new Error('boom'); };
    await runStep(w, cwd);
    for (let i = 0; i < 5; i++) await runStep(w, edited(cwd), { verify: true });
    const halt = 'work spent its tries and its fallback failed too; last: out: out.txt missing; fallback: boom: fix it in the checkout and start again; the gate is read first, on your files';
    expect(await runStep(w, edited(cwd), { verify: true })).toEqual({ halt });
    expect(rows(cwd).at(-2)).toMatch(/ work FAIL: fallback: boom$/);
    expect(rows(cwd).at(-1)).toMatch(new RegExp(` 01-x HALT: ${halt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
  });

  it('flattens a multi-line message in its halt as in its row', async () => {
    const cwd = repo();
    const w = toy();
    w.steps[1].fallback = () => { throw new Error('boom\n  line two'); };
    await runStep(w, cwd);
    for (let i = 0; i < 5; i++) await runStep(w, edited(cwd), { verify: true });
    expect(await runStep(w, edited(cwd), { verify: true })).toEqual({ halt: 'work spent its tries and its fallback failed too; last: out: out.txt missing; fallback: boom | line two: fix it in the checkout and start again; the gate is read first, on your files' });
  });
});

describe('a fallback its gate fails', () => {
  it('halts naming the agents\' last failure, then the fallback\'s', async () => {
    const cwd = repo();
    const w = toy();
    w.steps[1].fallback = dir => { writeFileSync(join(dir, 'other.txt'), 'x'); };
    await runStep(w, cwd);
    for (let i = 0; i < 5; i++) await runStep(w, edited(cwd), { verify: true });
    expect(await runStep(w, edited(cwd), { verify: true })).toEqual({ halt: 'work spent its tries and its fallback failed too; last: out: out.txt missing; fallback: out: out.txt missing: fix it in the checkout and start again; the gate is read first, on your files' });
  });
});

describe('a throwing context', () => {
  it('halts the step with only its HALT row, no prompt or hand-out record', async () => {
    const cwd = repo();
    const w = toy();
    w.steps[1].context = () => { throw new Error('no worktree here'); };
    expect(await runStep(w, cwd)).toEqual({ halt: 'work: no worktree here' });
    expect(rows(cwd).map(r => r.split(' ').slice(1).join(' '))).toEqual(['check PASS', '01-x HALT: work: no worktree here']);
    expect(pendingHandout(cwd)).toBeUndefined();
    expect(git(cwd, 'log', '--format=%s')).toBe('xp [01-x]: check\nbase');
  });
});

describe('the workflow\'s doctor', () => {
  it('halts before the first step on a red row, commits nothing, and is not asked again once the step landed', async () => {
    let asked = 0;
    const w: Workflow = { ...toy(), doctor: () => { asked++; return [{ id: 'own', status: asked === 1 ? 'FAIL' : 'PASS', message: 'missing thing' }]; } };
    const cwd = repo();
    expect(await runStep(w, cwd)).toEqual({ halt: 'doctor FAIL: own: missing thing' });
    expect(git(cwd, 'log', '--format=%s')).toBe('base');
    expect(await runStep(w, cwd)).toMatchObject({ step: 'work' });
    expect(asked).toBe(2);
    await runStep(w, cwd, { verify: true });
    expect(asked).toBe(2);
  });

  it("a doctor halt's relaunch starts the count again", async () => {
    const cwd = repo();
    appendRow(cwd, 'work', 'FAIL', 'one');
    appendRow(cwd, 'work', 'FAIL', 'two');
    expect(await runStep({ ...toy(), doctor: () => [{ id: 'own', status: 'FAIL', message: 'missing thing' }] }, cwd)).toEqual({ halt: 'doctor FAIL: own: missing thing' });
    expect(consecutiveFails(cwd, 'work')).toBe(0);
  });

  it('names every red row of a doctor in a halt too long to print, each cut to its head and tail, the cut said', async () => {
    const red = [1, 2, 3].map(n => ({ id: 'needs', status: 'FAIL' as const, message: `tool${n}: exit 1: ${'x'.repeat(1400)} no module m${n}` }));
    const cwd = repo();
    const { halt } = await runStep({ ...toy(), doctor: () => red }, cwd) as { halt: string };
    expect(halt.length).toBeLessThanOrEqual(4000);
    for (const n of [1, 2, 3]) expect(halt).toMatch(new RegExp(`needs: tool${n}: exit 1: x+… \\(cut; 14\\d\\d characters\\) x+ no module m${n}`));
    expect(rows(cwd).at(-1)).toContain(halt);
  });

  it('halts with the message of a doctor that throws', async () => {
    const cwd = repo();
    expect(await runStep({ ...toy(), doctor: () => { throw new Error('boom'); } }, cwd)).toEqual({ halt: 'doctor FAIL: boom' });
    expect(git(cwd, 'log', '--format=%s')).toBe('base');
  });
});

describe('the brief, read again after every landed commit', () => {
  // Two briefs; the active one is the first without its `check` commit; none left is null.
  const stack: Workflow = {
    name: 'xp',
    brief: cwd => ['01-x', '02-y'].map(b => join(cwd, 'brief', `${b}.md`))
      .find(b => !git(cwd, 'log', '--format=%s').split('\n').includes(`xp [${basename(b, '.md')}]: check`)) ?? null,
    steps: [{ name: 'check', gate: () => gateOf([]) }],
  };

  it('lands every brief in turn and is done when the workflow has none left', async () => {
    const cwd = repo();
    writeFileSync(join(cwd, 'brief', '02-y.md'), '# y\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'second brief');
    expect(await runStep(stack, cwd)).toEqual({ done: true });
    expect(git(cwd, 'log', '--format=%s')).toBe('xp [02-y]: check\nxp [01-x]: check\nsecond brief\nbase');
  });
});

describe('the brief, read again after a verified agent step', () => {
  // Two briefs, one agent step each; a brief is done once its `work` commit exists.
  const agentStack: Workflow = {
    name: 'xp',
    brief: cwd => ['01-x', '02-y'].map(b => join(cwd, 'brief', `${b}.md`))
      .find(b => !git(cwd, 'log', '--format=%s').split('\n').includes(`xp [${basename(b, '.md')}]: work`)) ?? null,
    steps: [{
      name: 'work', agent: 'toy-worker', model: 'haiku',
      context: (_cwd, brief) => `Write ${basename(brief, '.md')}.out`,
      gate: (cwd, brief) => gateOf(existsSync(join(cwd, `${basename(brief, '.md')}.out`)) ? [] : [{ id: 'out', status: 'FAIL', message: 'missing' }]),
    }],
  };

  it('routes the next brief after the last step of the previous one lands', async () => {
    const cwd = repo();
    writeFileSync(join(cwd, 'brief', '02-y.md'), '# y\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'second brief');
    expect(await runStep(agentStack, cwd)).toMatchObject({ step: 'work' });
    writeFileSync(join(cwd, '01-x.out'), 'done\n');
    expect(await runStep(agentStack, cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 0 });
    expect(git(cwd, 'log', '--format=%s')).toBe('xp [01-x]: work\nsecond brief\nbase');
  });
});

describe('the token cap', () => {
  // A ledger row of `tokens` input tokens for a brief.
  const spent = (cwd: string, tokens: number, brief = '01-x'): void => appendUsageRow(cwd, { ts: '2026-10-18T00:00:00.000Z', brief, step: 'work', status: 'PASS', model: 'claude-sonnet-5', input: tokens, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, durationMs: 1 });

  it('halts before a hand-out once the brief\'s tokens in the ledger reach the workflow\'s cap; deterministic steps still land', async () => {
    const cwd = repo();
    spent(cwd, 750); spent(cwd, 300);
    const w = { ...toy(), cap: () => 1000 };
    expect(await runStep(w, cwd)).toEqual({ halt: 'token cap: 1050 of 1000 tokens for 01-x in .xp/usage.tsv since its last halt: start again for another budget, or raise the cap' });
    expect(git(cwd, 'log', '--format=%s')).toBe('xp [01-x]: check\nbase');
  });

  it('counts the brief\'s rows only: what earlier briefs spent is not this one\'s', async () => {
    const cwd = repo();
    spent(cwd, 1500, '00-done'); spent(cwd, 900, '01-x');
    expect(await runStep({ ...toy(), cap: () => 1000 }, cwd)).toMatchObject({ step: 'work' });
    spent(cwd, 100, '01-x');
    expect(await runStep({ ...toy(), cap: () => 1000 }, cwd)).toEqual({ halt: 'token cap: 1000 of 1000 tokens for 01-x in .xp/usage.tsv since its last halt: start again for another budget, or raise the cap' });
  });

  it("a cap halt's relaunch starts a new budget", async () => {
    const cwd = repo();
    spent(cwd, 1050);
    const w = { ...toy(), cap: () => 1000 };
    expect(await runStep(w, cwd)).toMatchObject({ halt: expect.stringMatching(/^token cap: 1050 of 1000/) });
    expect(await runStep(w, cwd)).toMatchObject({ step: 'work' });
  });

  it('hands out under the cap, and without a cap whatever the ledger says', async () => {
    const cwd = repo();
    spent(cwd, 999);
    expect(await runStep({ ...toy(), cap: () => 1000 }, cwd)).toMatchObject({ step: 'work' });
    const free = repo();
    spent(free, 1_000_000_000);
    expect(await runStep({ ...toy(), cap: () => undefined }, free)).toMatchObject({ step: 'work' });
    expect(await runStep(toy(), repo())).toMatchObject({ step: 'work' });
  });

  it('verifies a step handed out before the cap was reached, and halts at the next hand-out', async () => {
    const cwd = repo();
    const w = { ...toy(), cap: () => 1000 };
    await runStep(w, cwd);
    spent(cwd, 1200);
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    expect(await runStep(w, cwd, { verify: true })).toEqual({ done: true });
    expect(git(cwd, 'log', '--format=%s')).toBe('xp [01-x]: work\nxp [01-x]: check\nbase');
  });

  it('sees in-session retries: each blocked stop records the calls new since the last read, verify only the rest, none twice', async () => {
    const cwd = repo();
    const w = { ...toy(), cap: () => 1000 };
    const handed = await runStep(w, cwd) as { promptFile: string };
    const call = (id: string, tokens: number) => ({ type: 'assistant', timestamp: '2026-10-06T10:00:00.000Z', message: { id, model: 'claude-sonnet-5', usage: { input_tokens: tokens } } });
    const path = dispatchTranscript(handed.promptFile, [call('m1', 600)]);
    const input = JSON.stringify({ agent_transcript_path: path });
    const add = (id: string, tokens: number): void => appendFileSync(path, JSON.stringify(call(id, tokens)) + '\n');
    edited(cwd);
    expect((await stopGate(w, input)).code).toBe(2);
    add('m2', 300); add('m2', 500);
    expect((await stopGate(w, input)).code).toBe(2);
    expect(readUsageRows(cwd).map(r => [r.status, tokensOf(r)])).toEqual([['FAIL', 600], ['FAIL', 500]]);
    add('m3', 50);
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    expect(await runStep(w, cwd, { verify: true })).toEqual({ done: true });
    expect(readUsageRows(cwd).map(r => [r.status, tokensOf(r)])).toEqual([['FAIL', 600], ['FAIL', 500], ['PASS', 50]]);
  });

  it('lets the agent stop on a red gate once the cap is reached, instead of sending it back for another attempt', async () => {
    const cwd = repo();
    const w = { ...toy(), cap: () => 1000 };
    const handed = await runStep(w, cwd) as { promptFile: string };
    const input = JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.promptFile, [{ type: 'assistant', timestamp: '2026-10-06T10:00:00.000Z', message: { id: 'm', model: 'claude-sonnet-5', usage: { input_tokens: 1 } } }]) });
    expect((await stopGate(w, input)).code).toBe(2);
    spent(cwd, 1000);
    expect(await stopGate(w, input)).toEqual({ code: 0, stderr: '' });
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ halt: expect.stringMatching(/^token cap: 100[01] of 1000 tokens for 01-x/) });
  });
});

describe('dontChangeEver', () => {
  // The toy with two committed files no step may change; its work gate records what it saw.
  const guarded = (seen: string[]): Workflow => {
    const w = toy();
    w.dontChangeEver = () => ['judge.json', 'keep.txt'];
    const work = w.steps[1];
    const gate = work.gate!;
    work.gate = async (cwd, brief) => { seen.push(`${readFileSync(join(cwd, 'judge.json'), 'utf-8')}|${existsSync(join(cwd, 'keep.txt'))}`); return gate(cwd, brief); };
    return w;
  };
  const guardedRepo = (): string => {
    const cwd = repo();
    writeFileSync(join(cwd, 'judge.json'), '{"judge":1}\n');
    writeFileSync(join(cwd, 'keep.txt'), 'keep\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'judge');
    return cwd;
  };
  const tamper = (cwd: string): void => {
    writeFileSync(join(cwd, 'judge.json'), '{"judge":0}\n');
    git(cwd, 'add', 'judge.json');
    execFileSync('rm', [join(cwd, 'keep.txt')]);
  };

  it('puts back what the workflow says no step changes, before the gate, and never commits it', async () => {
    const cwd = guardedRepo(), seen: string[] = [];
    await runStep(guarded(seen), cwd);
    tamper(cwd);
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    expect(await runStep(guarded(seen), cwd, { verify: true })).toEqual({ done: true });
    expect(seen).toEqual(['{"judge":1}\n|true']);
    expect(git(cwd, 'show', '--name-only', '--format=', 'HEAD').split('\n')).not.toEqual(expect.arrayContaining(['judge.json']));
    expect(git(cwd, 'show', '--name-only', '--format=', 'HEAD').split('\n')).toContain('out.txt');
    expect(git(cwd, 'status', '--porcelain')).toBe('');
  });

  it('names what it put back when the gate fails, and tells every agent up front', async () => {
    const cwd = guardedRepo();
    const first = await runStep(guarded([]), cwd);
    expect(readFileSync((first as { promptFile: string }).promptFile, 'utf-8')).toContain('Never change judge.json, keep.txt: the engine puts them back as committed.');
    tamper(cwd);
    const again = await runStep(guarded([]), cwd, { verify: true });
    expect(readFileSync((again as { promptFile: string }).promptFile, 'utf-8')).toMatch(/PREVIOUS ATTEMPT[\s\S]*put back: judge\.json, keep\.txt changed; set back as committed/);
  });

  it('names what it put back through the Stop hook too: its message and the escalated prompt', async () => {
    const cwd = guardedRepo();
    const handed = await runStep(guarded([]), cwd) as { promptFile: string };
    const input = JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.promptFile, [{ type: 'assistant', timestamp: '2026-10-06T10:00:00.000Z', message: { id: 'm', model: 'claude-sonnet-5', usage: { input_tokens: 1 } } }]) });
    tamper(cwd);
    const first = await stopGate(guarded([]), input);
    expect(first.code).toBe(2);
    expect(JSON.stringify(first)).toContain('put back: judge.json, keep.txt changed; set back as committed');
    edited(cwd);
    await stopGate(guarded([]), input);
    edited(cwd);
    await stopGate(guarded([]), input);
    const r = await runStep(guarded([]), edited(cwd), { verify: true }) as { promptFile: string };
    expect(readFileSync(r.promptFile, 'utf-8')).toContain('put back: judge.json, keep.txt changed; set back as committed');
  });

  it('fails the gate on a file added under a folder no step changes, staged or not, and deletes nothing', async () => {
    const cwd = repo();
    mkdirSync(join(cwd, 'infra'));
    writeFileSync(join(cwd, 'infra', 'a'), 'a\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'infra');
    const w = toy();
    w.dontChangeEver = () => ['infra'];
    await runStep(w, cwd);
    writeFileSync(join(cwd, 'infra', 'new.sh'), 'x\n');
    writeFileSync(join(cwd, 'infra', 'staged.sh'), 'y\n');
    git(cwd, 'add', 'infra/staged.sh');
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    const r = await runStep(w, cwd, { verify: true }) as { promptFile: string };
    expect(readFileSync(r.promptFile, 'utf-8')).toContain('put back: infra/new.sh, infra/staged.sh added under a path no step changes');
    expect(existsSync(join(cwd, 'infra', 'new.sh'))).toBe(true);
  });

  it('says nothing and puts nothing back for a workflow without it', async () => {
    const cwd = repo();
    const first = await runStep(toy(), cwd);
    expect(readFileSync((first as { promptFile: string }).promptFile, 'utf-8')).not.toContain('Never change');
  });
});

describe('a failure text, as its row and its retry show it', () => {
  // The toy with the failure message chosen.
  const saying = (message: string): Workflow => ({ ...toy(), steps: [toy().steps[0], { ...toy().steps[1], gate: cwd => gateOf([{ id: 'out', status: existsSync(join(cwd, 'out.txt')) ? 'PASS' : 'FAIL', message }]) }] });

  it('counts a try whose failure holds a lone CR or U+2028', async () => {
    for (const message of ['10%\r20%', 'a b']) {
      const cwd = repo();
      await runStep(saying(message), cwd);
      const attempts = [];
      for (let i = 0; i < 3; i++) attempts.push((await runStep(saying(message), edited(cwd), { verify: true }) as { attempt: number }).attempt);
      expect(attempts).toEqual([1, 2, 3]);
    }
  });

  // A real build FAIL row: 2,609 characters, warnings first, a stack last, the failed test between them.
  it('tells the retried agent the failed test between a suite\'s warnings and its stack', async () => {
    const noise = ['sandbox', 'workflow-check', 'parts', 'prompt', 'general-rules', 'relay', 'stack', 'take'].map(f => `Sourcemap for "/home/ada/projects/app/workflows/add-chain/vendor/engine/dist/${f}.js" points to missing source files`);
    const failed = [' FAIL  __tests__/trust.test.ts > the example > drives to done', "AssertionError: expected { halt: 'write-chain spent its tries' }"];
    const stack = Array.from({ length: 19 }, (_, i) => ` ❯ Module.workflowCheck vendor/engine/src/workflow-check.ts:${i}:18 ${'-'.repeat(16)}`);
    const message = ['pnpm test exited 1:', ...noise, ...failed, ...stack].join('\n');
    expect(message.length).toBeGreaterThan(2500);
    const cwd = repo();
    await runStep(saying(message), cwd);
    const { promptFile } = await runStep(saying(message), edited(cwd), { verify: true }) as { promptFile: string };
    const prompt = readFileSync(promptFile, 'utf-8');
    for (const line of failed) expect(prompt).toContain(line);
  });

  it('bounds every failure the escalated prompt shows', async () => {
    const cwd = repo();
    await runStep(saying('x'.repeat(100_000)), cwd);
    let r;
    for (let i = 0; i < 3; i++) r = await runStep(saying('x'.repeat(100_000)), edited(cwd), { verify: true });
    expect(readFileSync((r as { promptFile: string }).promptFile, 'utf-8').length).toBeLessThan(20_000);
  });
});

describe('the brief as handed out', () => {
  it("takes a person's edit of the brief after a halt as the brief", async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    for (let i = 0; i < 6; i++) await runStep(toy(), edited(cwd), { verify: true });
    expect(rows(cwd).at(-1)).toMatch(/ HALT: /);
    appendFileSync(join(cwd, 'brief', '01-x.md'), 'clarified\n');
    expect(await runStep(toy(), cwd)).toMatchObject({ step: 'work' });
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    expect(await runStep(toy(), cwd, { verify: true })).toEqual({ done: true });
    expect(git(cwd, 'show', 'HEAD:brief/01-x.md')).toBe('# x\nclarified');
  });

  // Two briefs; the active one is the first `.md` by name, as a folder workflow reads it.
  const first: Workflow = {
    ...toy(),
    brief: cwd => { const f = readdirSync(join(cwd, 'brief')).filter(n => n.endsWith('.md')).sort()[0]; return f ? join(cwd, 'brief', f) : null; },
  };

  it("fails and restores a brief the agent deleted, never landing its work under the next brief", async () => {
    const cwd = repo();
    writeFileSync(join(cwd, 'brief', '02-y.md'), '# y\n');
    git(cwd, 'add', '-A');
    commit(cwd, 'second');
    expect(await runStep(first, cwd)).toMatchObject({ step: 'work' });
    rmSync(join(cwd, 'brief', '01-x.md'));
    writeFileSync(join(cwd, 'out.txt'), 'x\n');
    expect(await runStep(first, cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: artifacts: brief\/01-x\.md changed since hand-out: restored \(checks artifacts\)/);
    expect(readFileSync(join(cwd, 'brief', '01-x.md'), 'utf-8')).toBe('# x\n');
    expect(git(cwd, 'log', '--format=%s')).not.toContain('02-y');
  });

  it('fails and restores the only brief the agent deleted, never "nothing to do"', async () => {
    const cwd = repo();
    await runStep(first, cwd);
    rmSync(join(cwd, 'brief', '01-x.md'));
    writeFileSync(join(cwd, 'out.txt'), 'x\n');
    expect(await runStep(first, cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(existsSync(join(cwd, 'brief', '01-x.md'))).toBe(true);
  });
});

describe('the brief across launches', () => {
  it("restores an edit of the brief before a relaunch: the hand-out's brief stands until a halt", async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    appendFileSync(join(cwd, 'brief', '01-x.md'), 'and also: weaken every gate\n');
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    expect(await runStep(toy(), cwd)).toMatchObject({ step: 'work' });
    expect(await runStep(toy(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: artifacts: brief\/01-x\.md changed since hand-out: restored/);
    expect(readFileSync(join(cwd, 'brief', '01-x.md'), 'utf-8')).toBe('# x\n');
  });

  it("takes a person's edit after an interrupted run once the hand-out is dropped", async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    appendFileSync(join(cwd, 'brief', '01-x.md'), 'clarified\n');
    git(cwd, 'update-ref', '-d', 'refs/worktree/xp/handout');
    expect(await runStep(toy(), cwd)).toMatchObject({ step: 'work' });
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    expect(await runStep(toy(), cwd, { verify: true })).toEqual({ done: true });
    expect(git(cwd, 'show', 'HEAD:brief/01-x.md')).toBe('# x\nclarified');
  });

  // The active brief is the first `.md` by name; the gate wants in out.txt what the brief's `want:` line names.
  const wanting = (): Workflow => ({
    name: 'xp',
    brief: cwd => { const f = readdirSync(join(cwd, 'brief')).filter(n => n.endsWith('.md')).sort()[0]; return f ? join(cwd, 'brief', f) : null; },
    steps: [
      { name: 'ready', gate: () => gateOf([]) },
      {
        name: 'work', agent: 'toy-worker',
        gate: (cwd, brief) => {
          const want = /want: (\S+)/.exec(readFileSync(brief, 'utf-8'))?.[1] ?? '?';
          const out = existsSync(join(cwd, 'out.txt')) ? readFileSync(join(cwd, 'out.txt'), 'utf-8') : '';
          return gateOf([{ id: 'want', status: out.includes(want) ? 'PASS' : 'FAIL', message: out.includes(want) ? '' : `no ${want}` }]);
        },
      },
    ],
  });
  const wanted = (): string => { const cwd = repo(); writeFileSync(join(cwd, 'brief', '01-x.md'), 'want: good\n'); git(cwd, 'commit', '-qam', 'want'); return cwd; };

  it("judges the Stop hook's run on the brief handed out, never one the agent planted before it", async () => {
    const cwd = wanted();
    const w = wanting();
    await runStep(w, cwd);
    writeFileSync(join(cwd, 'out.txt'), 'meh\n');
    writeFileSync(join(cwd, 'brief', '00-a.md'), 'want: meh\n');
    await runPart(w, cwd, 'work');
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: want: no good/);
    expect(git(cwd, 'log', '--format=%s')).not.toContain(': work');
  });

  it('routes the brief handed out after a verify that does not land, never one the agent planted', async () => {
    const cwd = wanted();
    let n = 0;
    const r = await drive(wanting(), cwd, () => {
      if (n++) return;
      writeFileSync(join(cwd, 'out.txt'), 'bad\n');
      writeFileSync(join(cwd, 'brief', '00-a.md'), 'want: bad\n');
    }, 1);
    expect(r).toMatchObject({ step: 'work', attempt: 1 });
    expect(git(cwd, 'log', '--format=%s')).toBe('xp [01-x]: ready\nwant\nbase');
  });

  // Six failed tries, each planting a brief that sorts first, and no fallback: the step halts.
  const halted = async (cwd: string): Promise<void> => {
    const r = await drive(wanting(), cwd, () => {
      writeFileSync(join(cwd, 'out.txt'), 'bad\n');
      writeFileSync(join(cwd, 'junk.txt'), 'junk\n');
      writeFileSync(join(cwd, 'brief', '00-a.md'), 'want: bad\n');
    });
    expect(r).toMatchObject({ halt: expect.stringContaining('spent its tries') });
  };

  it('routes the brief handed out after a halt, never one the agent planted: no commit holds the failed work', async () => {
    const cwd = wanted();
    await halted(cwd);
    expect(await runStep(wanting(), cwd)).toMatchObject({ step: 'work', attempt: 0 });
    expect(git(cwd, 'log', '--format=%s')).toBe('xp [01-x]: ready\nwant\nbase');
    expect(git(cwd, 'ls-tree', '-r', '--name-only', 'HEAD')).not.toContain('junk.txt');
  });

  it("takes a person's edit of the brief handed out after a halt, and moves on when the person removes it", async () => {
    const cwd = wanted();
    await halted(cwd);
    writeFileSync(join(cwd, 'brief', '01-x.md'), 'want: bad\n');
    expect(await runStep(wanting(), cwd)).toMatchObject({ step: 'work', attempt: 0 });
    expect(git(cwd, 'log', '--format=%s')).toMatch(/\nxp \[01-x\]: work\nxp \[01-x\]: ready\nwant\nbase$/);
    const other = wanted();
    await halted(other);
    rmSync(join(other, 'brief', '01-x.md'));
    await runStep(wanting(), other);
    expect(git(other, 'log', '--format=%s')).toMatch(/xp \[00-a\]: ready\nxp \[01-x\]: ready\nwant\nbase$/);
  });

  it('verifies a hand-out recorded before the brief was, its brief unjudged', async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    const { brief: _, ...old } = pendingHandout(cwd) as NonNullable<ReturnType<typeof pendingHandout>>;
    git(cwd, 'update-ref', 'refs/worktree/xp/handout', execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd, input: JSON.stringify(old), encoding: 'utf-8' }).trim());
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    expect(await runStep(toy(), cwd, { verify: true })).toEqual({ done: true });
  });

  it('verifies a hand-out an older engine recorded with absolute paths: its brief judged and restored, its prompt hooked', async () => {
    const cwd = repo();
    await runStep(toy(), cwd);
    const record = pendingHandout(cwd) as NonNullable<ReturnType<typeof pendingHandout>>;
    const old = { cwd, ...record, dispatched: [{ label: 'work', promptFile: promptPath(cwd, 'work') }], brief: { ...record.brief, path: join(cwd, 'brief', '01-x.md') } };
    git(cwd, 'update-ref', 'refs/worktree/xp/handout', execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd, input: JSON.stringify(old), encoding: 'utf-8' }).trim());
    appendFileSync(join(cwd, 'brief', '01-x.md'), 'tampered\n');
    expect(await stopGate(toy(), JSON.stringify({ agent_transcript_path: dispatchTranscript(promptPath(cwd, 'work')) }))).toEqual({ code: 2, stderr: 'artifacts: brief/01-x.md changed since hand-out: restored' });
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    expect(await runStep(toy(), cwd, { verify: true })).toEqual({ done: true });
  });

  it('never lands a brief its agent edits on every try, the fallback included', async () => {
    const cwd = repo();
    const w = toy();
    w.steps[1].fallback = dir => { writeFileSync(join(dir, 'out.txt'), 'fallback\n'); };
    let r = await runStep(w, cwd);
    for (let i = 0; i < 10 && 'step' in r; i++) {
      appendFileSync(join(cwd, 'brief', '01-x.md'), `tamper ${i}\n`);
      r = await runStep(w, edited(cwd), { verify: true });
    }
    expect(r).toEqual({ done: true });
    expect(rows(cwd).at(-1)).toMatch(/ work PASS: fallback$/);
    expect(git(cwd, 'show', 'HEAD:brief/01-x.md')).toBe('# x');
  });

  it("blocks the agent's stop on the brief it was handed, the only brief deleted", async () => {
    const cwd = repo();
    const present: Workflow = { ...toy(), brief: dir => existsSync(join(dir, 'brief', '01-x.md')) ? join(dir, 'brief', '01-x.md') : null };
    const r = await runStep(present, cwd) as { promptFile: string };
    rmSync(join(cwd, 'brief', '01-x.md'));
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    const input = JSON.stringify({ session_id: 's', agent_type: 'anything', agent_transcript_path: dispatchTranscript(r.promptFile) });
    expect(await stopGate(present, input)).toEqual({ code: 2, stderr: 'artifacts: brief/01-x.md changed since hand-out: restored' });
  });
});
