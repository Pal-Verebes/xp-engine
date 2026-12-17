import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commit, edited, git, repo } from './helpers/repo.js';
import { appendRow } from '../src/history.js';
import { labels, parted } from './helpers/parted.js';
import { pendingHandout, noteTranscript, noteUsage } from '../src/artifacts.js';
import { recordUsage } from '../src/gate.js';
import { readUsageRows, tokensOf } from '../src/usage.js';
import { callTranscript } from './helpers/transcript.js';
import { drive, runStep } from '../src/step.js';
import { gateOf } from '../src/workflow.js';
import { spawnDetached } from '../src/background.js';
import { partOutFile, partPidFile, type StartPart } from '../src/parts.js';
import { scratchDir } from '../src/scratch.js';
import { BoxDown } from '../src/sandbox.js';
import { tempDir } from './helpers/temp-dir.js';

describe('a step with parts, handed out', () => {
  it('starts the deterministic part and dispatches each agent part with its own prompt and model', async () => {
    const cwd = repo();
    const r = await runStep(parted(), cwd);
    expect(r).toMatchObject({ step: 'check', parts: [
      { part: 'a', agent: 'toy-a', model: 'haiku', attempt: 0, promptFile: expect.stringMatching(/prompt-check%2Fa\.txt$/) },
      { part: 'b', agent: 'toy-b', model: 'sonnet', attempt: 0, promptFile: expect.stringMatching(/prompt-check%2Fb\.txt$/) },
    ] });
    expect(readFileSync((r as { parts: { promptFile: string }[] }).parts[1].promptFile, 'utf-8')).toContain('Write b.txt.');
    expect(readFileSync(join(cwd, 'm.txt'), 'utf-8')).toBe('measured\n');
    expect(pendingHandout(cwd)).toMatchObject({ step: 'check', started: ['check/m'], passed: [], dispatched: [{ label: 'check/a' }, { label: 'check/b' }] });
  });

  it('lands a step whose every part is deterministic at hand-out, without a dispatch: a skipped agent part included', async () => {
    const cwd = repo();
    const w = parted({ a: { skip: () => true, gate: () => gateOf([]) }, b: { skip: () => true, gate: () => gateOf([]) } });
    expect(await runStep(w, cwd)).toEqual({ done: true });
    expect(labels(cwd)).toEqual(['ready PASS', 'check/a PASS', 'check/b PASS', 'check/m PASS']);
    expect(git(cwd, 'log', '--format=%s')).toBe('xp [01-x]: check\nxp [01-x]: ready\nbase');
  });

  it("keeps the hand-out's hold on HEAD after one part's play halts: a sibling still working cannot land the step by its own commit", async () => {
    const cwd = repo();
    await runStep(parted(), cwd);
    // A part's harness failed: its play writes the engine's HALT row while its sibling works on.
    appendRow(cwd, 'check/a', 'HALT', 'check/a on codex: login red');
    writeFileSync(join(cwd, 'b.txt'), 'b\n');
    git(cwd, 'add', '-A');
    commit(cwd, 'xp [01-x]: check');
    expect(await runStep(parted(), cwd)).toEqual({ halt: expect.stringMatching(/^HEAD moved during check: /) });
  });

  it('re-hands out an agent part whose skip turned true after its failed try: skip is asked only at the first hand-out', async () => {
    const cwd = repo();
    const w = parted({ a: { skip: (c: string) => existsSync(join(c, 'a.draft')) } });
    await runStep(w, cwd);
    writeFileSync(join(cwd, 'a.draft'), 'x\n');
    writeFileSync(join(cwd, 'b.txt'), 'b\n');
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'check', parts: [{ part: 'a', attempt: 1 }] });
  });
});

describe('a step with parts, verified', () => {
  it('re-hands out only the failing part, with its failure in its prompt and its own attempt count; one commit once both pass', async () => {
    const cwd = repo();
    await runStep(parted(), cwd);
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    const again = await runStep(parted(), cwd, { verify: true }) as { parts: { part: string; attempt: number; promptFile: string }[] };
    expect(again.parts.map(p => [p.part, p.attempt])).toEqual([['b', 1]]);
    expect(readFileSync(again.parts[0].promptFile, 'utf-8')).toMatch(/PREVIOUS ATTEMPT[\s\S]*b\.txt: b\.txt missing/);
    expect(labels(cwd)).toEqual(['ready PASS', 'check/m PASS', 'check/a PASS', 'check/b FAIL: b.txt: b.txt missing (checks b.txt)']);
    writeFileSync(join(cwd, 'b.txt'), 'b\n');
    expect(await runStep(parted(), cwd, { verify: true })).toEqual({ done: true });
    expect(labels(cwd).at(-1)).toBe('check/b PASS');
    expect(git(cwd, 'log', '--format=%s')).toBe('xp [01-x]: check\nxp [01-x]: ready\nbase');
    expect(git(cwd, 'status', '--porcelain')).toBe('');
  });

  it('judges a carried PASS again on the tree that lands: a later part that removed its file hands it out again', async () => {
    const cwd = repo();
    await runStep(parted(), cwd);
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    await runStep(parted(), cwd, { verify: true });
    rmSync(join(cwd, 'a.txt'));
    writeFileSync(join(cwd, 'b.txt'), 'b\n');
    const r = await runStep(parted(), cwd, { verify: true }) as { parts: { part: string }[] };
    expect(r.parts.map(p => p.part)).toEqual(['a']);
    expect(labels(cwd).slice(-2)).toEqual(['check/b PASS', 'check/a FAIL: a.txt: a.txt missing (checks a.txt)']);
    expect(git(cwd, 'log', '--format=%s')).toBe('xp [01-x]: ready\nbase');
  });

  it('a commit that fails leaves every unit passed: the relaunch judges them again and commits, no agent dispatched', async () => {
    const cwd = repo();
    await runStep(parted(), cwd);
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    writeFileSync(join(cwd, 'b.txt'), 'b\n');
    git(cwd, 'config', 'commit.gpgsign', 'true');
    git(cwd, 'config', 'gpg.program', 'false');
    await expect(runStep(parted(), cwd, { verify: true })).rejects.toThrow(/gpg/);
    git(cwd, 'config', '--unset', 'commit.gpgsign');
    expect(await runStep(parted(), cwd)).toEqual({ done: true });
    expect(git(cwd, 'log', '--format=%s')).toBe('xp [01-x]: check\nxp [01-x]: ready\nbase');
  });

  it("a hand-out over a pending one reads its agents' noted usage first: a relaunch with step loses no tokens", async () => {
    const cwd = repo();
    await runStep(parted(), cwd);
    noteTranscript(cwd, 'check/a', callTranscript(5000));
    await runStep(parted(), cwd);
    expect(readUsageRows(cwd).map(r => [r.step, r.status, tokensOf(r)])).toEqual([['check/a', 'FAIL', 5000]]);
  });

  it('records each part\'s noted transcript under its label', async () => {
    const cwd = repo();
    await runStep(parted(), cwd);
    noteTranscript(cwd, 'check/a', callTranscript(5));
    noteTranscript(cwd, 'check/b', callTranscript(7));
    await runStep(parted(), cwd, { verify: true });
    expect(readUsageRows(cwd).map(r => [r.step, r.status, tokensOf(r)])).toEqual([['check/a', 'FAIL', 5], ['check/b', 'FAIL', 7]]);
  });

  it('a part that passed is not judged as tampering with its sibling: the PASS rows come after every gate', async () => {
    const cwd = repo();
    await runStep(parted(), cwd);
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    writeFileSync(join(cwd, 'b.txt'), 'b\n');
    expect(await runStep(parted(), cwd, { verify: true })).toEqual({ done: true });
    expect(labels(cwd).filter(l => l.includes('FAIL'))).toEqual([]);
  });

  it('halts on a deterministic part\'s FAIL without a FAIL row, and starts it again on the next step', async () => {
    const cwd = repo();
    let red = true;
    const w = parted();
    w.steps[1].parts![2] = { name: 'm', gate: () => gateOf([{ id: 'm', status: red ? 'FAIL' : 'PASS', message: red ? 'crashed' : '' }]) };
    await runStep(w, cwd);
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: 'check/m FAIL: m: crashed: fix it in the checkout and start again; the gate is read first, on your files' });
    red = false;
    const r = await runStep(w, cwd);
    expect(r).toMatchObject({ step: 'check' });
    expect(pendingHandout(cwd)?.started).toEqual(['check/m']);
  });

  it('records the dispatched parts\' usage when a deterministic part\'s FAIL or down box halts the verify', async () => {
    for (const halt of [() => gateOf([{ id: 'm', status: 'FAIL', message: 'crashed' }]), () => { throw new BoxDown('no box'); }]) {
      const cwd = repo();
      const w = parted();
      w.steps[1].parts![2] = { name: 'm', gate: halt };
      await runStep(w, cwd);
      noteTranscript(cwd, 'check/a', callTranscript(5));
      noteTranscript(cwd, 'check/b', callTranscript(7));
      expect((await runStep(w, cwd, { verify: true }) as { halt: string }).halt).toMatch(/crashed|no box/);
      expect(readUsageRows(cwd).map(r => [r.step, r.status, tokensOf(r)])).toEqual([['check/a', 'FAIL', 5], ['check/b', 'FAIL', 7]]);
    }
  });

  it('records the dispatched parts\' usage when a dispatched part\'s gate finds its box down or lacking a tool', async () => {
    const cwd = repo();
    const w = parted({ a: { gate: () => { throw new BoxDown('no tool'); } } });
    await runStep(w, cwd);
    noteTranscript(cwd, 'check/a', callTranscript(5));
    noteTranscript(cwd, 'check/b', callTranscript(7));
    expect((await runStep(w, cwd, { verify: true }) as { halt: string }).halt).toMatch(/no tool/);
    expect(readUsageRows(cwd).map(r => [r.step, r.status, tokensOf(r)])).toEqual([['check/a', 'FAIL', 5], ['check/b', 'FAIL', 7]]);
  });

  it('records the dispatched parts\' usage when the verify throws outside any gate', async () => {
    const cwd = repo();
    let down = false;
    const w = { ...parted(), dontChangeEver: () => { if (down) throw new BoxDown('no box'); return []; } };
    await runStep(w, cwd);
    noteTranscript(cwd, 'check/a', callTranscript(5));
    noteTranscript(cwd, 'check/b', callTranscript(7));
    down = true;
    expect((await runStep(w, cwd, { verify: true }) as { halt: string }).halt).toMatch(/no box/);
    expect(readUsageRows(cwd).map(r => [r.step, r.status, tokensOf(r)])).toEqual([['check/a', 'FAIL', 5], ['check/b', 'FAIL', 7]]);
  });

  it('counts a harness\'s noted usage once, however often it is read', async () => {
    const cwd = repo();
    const w = parted();
    await runStep(w, cwd);
    noteUsage(cwd, 'check/a', { model: 'm', input: 3, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 1, durationMs: 9 });
    recordUsage(w, cwd, w.brief(cwd) as string, { label: 'check/a', pass: false });
    recordUsage(w, cwd, w.brief(cwd) as string, { label: 'check/a', pass: false });
    expect(readUsageRows(cwd).map(r => [r.step, tokensOf(r)])).toEqual([['check/a', 4]]);
  });
});

describe('a part out of attempts', () => {
  it('escalates the part after three failures, then lands its fallback as PASS: fallback after six; its sibling keeps its own count', async () => {
    const cwd = repo();
    const w = parted({ b: { escalation: 'opus', fallback: (dir: string) => { writeFileSync(join(dir, 'b.txt'), 'fallback\n'); } } });
    let r = await runStep(w, cwd);
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    for (let i = 1; i <= 3; i++) r = await runStep(w, edited(cwd), { verify: true });
    expect((r as { parts: { part: string; attempt: number; model: string }[] }).parts).toEqual([expect.objectContaining({ part: 'b', attempt: 3, model: 'opus' })]);
    for (let i = 4; i <= 6; i++) r = await runStep(w, edited(cwd), { verify: true });
    expect(r).toEqual({ done: true });
    expect(labels(cwd).at(-1)).toBe('check/b PASS: fallback');
    expect(labels(cwd).filter(l => l.startsWith('check/a'))).toEqual(['check/a PASS']);
  });

  it('halts naming the part when it has no fallback', async () => {
    const cwd = repo();
    let r = await runStep(parted(), cwd);
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    for (let i = 1; i <= 6; i++) r = await runStep(parted(), edited(cwd), { verify: true });
    expect(r).toEqual({ halt: 'check/b spent its tries and has no fallback; last: b.txt: b.txt missing: fix it in the checkout and start again; the gate is read first, on your files' });
  });

  it('keeps a part its fallback landed when a later part halts: the relaunch hands out only the halted part', async () => {
    const cwd = repo();
    const w = parted({ a: { fallback: (dir: string) => { writeFileSync(join(dir, 'a.txt'), 'fallback\n'); } } });
    let r = await runStep(w, cwd);
    for (let i = 1; i <= 6; i++) r = await runStep(w, edited(cwd), { verify: true });
    expect(r).toHaveProperty('halt');
    expect(labels(cwd)).toContain('check/a PASS: fallback');
    const again = await runStep(w, cwd) as { parts: { part: string }[] };
    expect(again.parts.map(p => p.part)).toEqual(['b']);
  });

  it('keeps a part a person\'s fix landed when a later part\'s prompt is refused: the relaunch hands out only that part', async () => {
    const cwd = repo();
    let refuse = false;
    const w = parted({ b: { context: () => { if (refuse) throw new Error('no prompt'); return 'Write b.txt.'; } } });
    let r = await runStep(w, cwd);
    for (let i = 1; i <= 6; i++) r = await runStep(w, edited(cwd), { verify: true });
    expect(r).toHaveProperty('halt');
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    refuse = true;
    expect(await runStep(w, cwd)).toEqual({ halt: expect.stringMatching(/^check\/b: .*no prompt/) });
    refuse = false;
    const again = await runStep(w, cwd) as { parts: { part: string }[] };
    expect(again.parts.map(p => p.part)).toEqual(['b']);
  });

  it('passes a person\'s fix after a halt without an agent: the gate is read first, on the checkout', async () => {
    const cwd = repo();
    let r = await runStep(parted(), cwd);
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    for (let i = 1; i <= 6; i++) r = await runStep(parted(), edited(cwd), { verify: true });
    expect(r).toHaveProperty('halt');
    writeFileSync(join(cwd, 'b.txt'), 'b\n');
    expect(await runStep(parted(), cwd)).toEqual({ done: true });
    expect(labels(cwd).at(-1)).toBe('check/b PASS');
  });
});

describe('a deterministic part in its own process', () => {
  it('halts naming the part and its output when the process dies without a verdict', async () => {
    const cwd = repo();
    const dies: StartPart = async (dir, label) => {
      spawnDetached(dir, [process.execPath, '-e', 'console.log("boom"); process.exit(3)'], partOutFile(dir, label), partPidFile(dir, label));
    };
    await runStep(parted(), cwd, { start: dies });
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    writeFileSync(join(cwd, 'b.txt'), 'b\n');
    expect(await runStep(parted(), cwd, { verify: true, start: dies })).toEqual({ halt: 'check/m FAIL: part: check/m ended without a verdict: boom: fix it in the checkout and start again; the gate is read first, on your files' });
  });

  it('keeps a crashed part\'s message, not its stack\'s last lines', async () => {
    const cwd = repo();
    const frames = Array.from({ length: 12 }, (_, i) => `    at frame${i} (file.js:1:1)`);
    const text = ['Error: the world is gone', ...frames, '', 'Node.js v24.14.0'].join('\n');
    const dies: StartPart = async (dir, label) => {
      spawnDetached(dir, [process.execPath, '-e', `process.stderr.write(${JSON.stringify(text)}); process.exit(1)`], partOutFile(dir, label), partPidFile(dir, label));
    };
    await runStep(parted(), cwd, { start: dies });
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    writeFileSync(join(cwd, 'b.txt'), 'b\n');
    const r = await runStep(parted(), cwd, { verify: true, start: dies }) as { halt: string };
    expect(r.halt).toContain('Error: the world is gone');
    expect(r.halt).toContain('Node.js v24.14.0');
  });

  it('does not start a part twice while its process runs: a restarted hand-out waits for the run in flight', async () => {
    const cwd = repo();
    const marker = join(tempDir('xp-mark-'), 'starts');
    const slow: StartPart = async (dir, label) => {
      const verdict = join(scratchDir(dir), `part-${encodeURIComponent(label)}.json`);
      spawnDetached(dir, [process.execPath, '-e', `require('fs').appendFileSync(${JSON.stringify(marker)}, 'x'); setTimeout(() => require('fs').writeFileSync(${JSON.stringify(verdict)}, '{"pass":true,"checks":[]}'), 800)`], partOutFile(dir, label), partPidFile(dir, label));
    };
    await runStep(parted(), cwd, { start: slow });
    await runStep(parted(), cwd, { start: slow });
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    writeFileSync(join(cwd, 'b.txt'), 'b\n');
    expect(await runStep(parted(), cwd, { verify: true, start: slow })).toEqual({ done: true });
    expect(readFileSync(marker, 'utf-8')).toBe('x');
  });
});

describe('drive with parts', () => {
  it('plays each agent part by its label and lands the step', async () => {
    const cwd = repo();
    const played: string[] = [];
    const r = await drive(parted(), cwd, (label, _prompt, dir) => {
      played.push(label);
      writeFileSync(join(dir, `${label.split('/')[1]}.txt`), 'x\n');
    });
    expect(r).toEqual({ done: true });
    expect(played).toEqual(['check/a', 'check/b']);
  });
});
