import { describe, it, expect, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { edited, git, repo, toyBrief } from './helpers/repo.js';
import { racyRewrite } from './helpers/racy.js';
import { dispatchTranscript } from './helpers/transcript.js';
import { tempDir } from './helpers/temp-dir.js';
import { BOUND_MS, until } from './helpers/ready.js';
import { transcriptOf, treeId } from '../src/artifacts.js';
import { promptFileOf } from '../src/claude-code.js';
import { commitAll } from '../src/commit.js';
import { appendRow, rows } from '../src/history.js';
import { spawnDetached } from '../src/background.js';
import { alive } from '../src/scratch.js';
import { main, stopGate } from '../src/main.js';
import { STILL_RUNNING } from '../src/claude-code.js';
import { partOutFile, partPidFile, type StartPart } from '../src/parts.js';
import { sandboxDir, scratchDir } from '../src/scratch.js';
import { runStep } from '../src/step.js';
import { gateOf, type Workflow } from '../src/workflow.js';

const w: Workflow = {
  name: 'xp', brief: toyBrief('work'),
  steps: [
    { name: 'ready', gate: () => gateOf([]) },
    { name: 'work', agent: 'toy-worker', context: () => 'Write out.txt.', gate: cwd => gateOf([{ id: 'out', status: existsSync(join(cwd, 'out.txt')) ? 'PASS' : 'FAIL', message: 'out.txt missing' }]) },
  ],
};
const stop = (transcript: string) => stopGate(w, JSON.stringify({ session_id: 's', agent_type: 'anything', agent_transcript_path: transcript }));

// A checkout with `work` handed out, and the dispatched agent's transcript.
async function handedOut(): Promise<{ cwd: string; transcript: string }> {
  const cwd = repo();
  const r = await runStep(w, cwd) as { promptFile: string };
  return { cwd, transcript: dispatchTranscript(r.promptFile) };
}

describe('xp stop-gate', () => {
  it("never runs a foreign workflow's gate on a dispatch, nor verifies its hand-out", async () => {
    let runs = 0;
    const other: Workflow = { ...w, name: 'other', steps: [w.steps[0], { ...w.steps[1], gate: () => { runs++; return gateOf([]); } }] };
    const { cwd, transcript } = await handedOut();
    const before = rows(cwd).length;
    expect(await stopGate(other, JSON.stringify({ agent_transcript_path: transcript }))).toEqual({ code: 0, stderr: '' });
    expect(runs).toBe(0);
    expect(rows(cwd)).toHaveLength(before);
    expect(await runStep(other, cwd, { verify: true })).toMatchObject({ step: 'work' });
    expect(runs).toBe(0);
    expect(git(cwd, 'log', '--format=%s')).not.toMatch(/: work/);
  });

  it('finds the step by the prompt in the transcript: blocks (exit 2) with the failing checks, lets the agent end once the gate passes', async () => {
    const { cwd, transcript } = await handedOut();
    expect(await stop(transcript)).toEqual({ code: 2, stderr: 'out: out.txt missing' });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: out: out\.txt missing \(checks out\)(?: \(tree \w+\))?$/);
    writeFileSync(join(cwd, 'out.txt'), 'x');
    expect(await stop(transcript)).toEqual({ code: 0, stderr: '' });
  });

  it('lets the agent end after the third failure of a tier, so the driver escalates', async () => {
    const { cwd, transcript } = await handedOut();
    appendRow(cwd, 'work', 'FAIL', 'a');
    appendRow(cwd, 'work', 'FAIL', 'b');
    const before = rows(cwd).length;
    expect(await stop(transcript)).toEqual({ code: 0, stderr: '' });
    expect(rows(cwd)).toHaveLength(before);
  });

  it('gates every same-tree stop until the next row would start a new tier, then ends the session once', async () => {
    const { cwd, transcript } = await handedOut();
    const codes: number[] = [];
    edited(cwd);
    for (let i = 0; i < 7; i++) codes.push((await stop(transcript)).code);
    expect(codes).toEqual([2, 2, 2, 2, 2, 2, 0]);
    expect(rows(cwd).filter(r => r.includes(' work FAIL'))).toHaveLength(6);
  });

  it("runs no gate at a tier's third failure: the driver's verify judges it, once", async () => {
    let runs = 0;
    const counted: Workflow = { ...w, steps: w.steps.map(s => (s.name === 'work' ? { ...s, gate: () => { runs++; return gateOf([{ id: 'out', status: 'FAIL', message: 'out.txt missing' }]); } } : s)) };
    const { cwd, transcript } = await handedOut();
    appendRow(cwd, 'work', 'FAIL', 'a');
    appendRow(cwd, 'work', 'FAIL', 'b');
    edited(cwd);
    expect(await stopGate(counted, JSON.stringify({ session_id: 's', agent_type: 'anything', agent_transcript_path: transcript }))).toEqual({ code: 0, stderr: '' });
    expect(await runStep(counted, cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 3 });
    expect(runs).toBe(1);
  });

  it("bounds the failure it returns to the agent as a halt is bounded", async () => {
    const cwd = repo();
    const loud: Workflow = { ...w, steps: [w.steps[0], { ...w.steps[1], gate: () => gateOf([{ id: 'out', status: 'FAIL', message: 'x'.repeat(100_000) }]) }] };
    const r = await runStep(loud, cwd) as { promptFile: string };
    const { stderr } = await stopGate(loud, JSON.stringify({ session_id: 's', agent_type: 'anything', agent_transcript_path: dispatchTranscript(r.promptFile) }));
    expect(stderr).toMatch(/^out: x+… \(cut; 100005 characters\) x+$/);
  });

  it('blocks an agent that edited the brief, naming the artifact', async () => {
    const { cwd, transcript } = await handedOut();
    writeFileSync(join(cwd, 'out.txt'), 'x');
    writeFileSync(join(cwd, 'brief', '01-x.md'), 'changed');
    expect(await stop(transcript)).toEqual({ code: 2, stderr: 'artifacts: brief/01-x.md changed since hand-out: restored' });
  });

  it('notes the transcript under the step\'s label whatever the gate says', async () => {
    const { cwd, transcript } = await handedOut();
    await stop(transcript);
    expect(transcriptOf(cwd, 'work')).toBe(transcript);
  });

  it('does nothing for a transcript without a dispatch line, a prompt no record names, a step the workflow lacks, or a bad payload', async () => {
    const { cwd, transcript } = await handedOut();
    const before = rows(cwd).length;
    const none = join(tempDir('xp-agent-'), 'a.jsonl');
    writeFileSync(none, JSON.stringify({ type: 'user', message: { content: 'hello' } }) + '\n');
    expect(await stop(none)).toEqual({ code: 0, stderr: '' });
    expect(await stop(dispatchTranscript(join(tempDir('xp-elsewhere-'), 'prompt-work.txt')))).toEqual({ code: 0, stderr: '' });
    const other: Workflow = { ...w, steps: [w.steps[0]] };
    expect(await stopGate(other, JSON.stringify({ agent_transcript_path: transcript }))).toEqual({ code: 0, stderr: '' });
    expect(await stopGate(w, '{')).toEqual({ code: 0, stderr: '' });
    expect(await stopGate(w, JSON.stringify({ session_id: 's' }))).toEqual({ code: 0, stderr: '' });
    expect(rows(cwd)).toHaveLength(before);
    expect(transcriptOf(cwd, 'work')).toBeUndefined();
  });

  it('passes once the step landed: the record is gone', async () => {
    const { cwd, transcript } = await handedOut();
    writeFileSync(join(cwd, 'out.txt'), 'x');
    expect(await runStep(w, cwd, { verify: true })).toEqual({ done: true });
    expect(await stop(transcript)).toEqual({ code: 0, stderr: '' });
  });
});

// A gate in its own process that ends after ms with the given verdict, counting its starts in a marker file.
const slowGate = (marker: string, ms: number, verdict: object): StartPart => async (dir, label) => {
  const file = join(scratchDir(dir), `part-${encodeURIComponent(label)}.json`);
  spawnDetached(dir, [process.execPath, '-e', `require('fs').appendFileSync(${JSON.stringify(marker)}, 'x'); setTimeout(() => require('fs').writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(JSON.stringify(verdict))}), ${ms})`], partOutFile(dir, label), partPidFile(dir, label));
};
const payload = (transcript: string) => JSON.stringify({ session_id: 's', agent_type: 'anything', agent_transcript_path: transcript });
const red = { pass: false, checks: [{ id: 'out', status: 'FAIL', message: 'slow and red' }] };

describe('xp stop-gate on a slow gate', () => {
  it('--no-wait answers "still running" at once while the run is alive: the relay asks again from the box', async () => {
    const { cwd, transcript } = await handedOut();
    const sleeper = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    writeFileSync(partPidFile(cwd, 'work'), String(sleeper.pid));
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([payload(transcript)]) as unknown as typeof process.stdin);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const t0 = Date.now();
    try {
      expect(await main(w, ['stop-gate', '--no-wait'], {})).toBe(2);
      expect(err.mock.calls.map(c => c[0])).toEqual([`${STILL_RUNNING}\n`]);
    } finally { sleeper.kill(); vi.restoreAllMocks(); }
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it('answers "still running" while the gate runs, no row; the next stop collects the same run\'s FAIL and blocks with it', async () => {
    const { cwd, transcript } = await handedOut();
    const marker = join(tempDir('xp-mark-'), 'starts');
    const before = rows(cwd).length;
    expect(await stopGate(w, payload(transcript), { start: slowGate(marker, 800, red), waitMs: 50 })).toEqual({ code: 2, stderr: STILL_RUNNING });
    expect(rows(cwd)).toHaveLength(before);
    expect(await stopGate(w, payload(transcript), { start: slowGate(marker, 800, red), waitMs: 10_000 })).toEqual({ code: 2, stderr: 'out: slow and red' });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: out: slow and red \(checks out\)(?: \(tree \w+\))?$/);
    expect(readFileSync(marker, 'utf-8')).toBe('x');
  });

  it('lets the agent end once the run it waited on passes', async () => {
    const { cwd, transcript } = await handedOut();
    const marker = join(tempDir('xp-mark-'), 'starts');
    expect(await stopGate(w, payload(transcript), { start: slowGate(marker, 500, { pass: true, checks: [] }), waitMs: 10_000 })).toEqual({ code: 0, stderr: '' });
    expect(rows(cwd).filter(r => / work /.test(r))).toHaveLength(0);
  });

  it('verify waits for a hook run still going, then judges the changed tree with its own gate', async () => {
    const { cwd, transcript } = await handedOut();
    const marker = join(tempDir('xp-mark-'), 'starts');
    expect(await stopGate(w, payload(transcript), { start: slowGate(marker, 800, red), waitMs: 50 })).toEqual({ code: 2, stderr: STILL_RUNNING });
    writeFileSync(join(cwd, 'out.txt'), 'x');
    expect(await runStep(w, cwd, { verify: true })).toEqual({ done: true });
    expect(existsSync(partPidFile(cwd, 'work'))).toBe(false);
  });

  it('blocks with a FAIL naming the crash when the run it waited on died without a verdict, never starting another', async () => {
    const { cwd, transcript } = await handedOut();
    const marker = join(tempDir('xp-mark-'), 'starts');
    const dies: StartPart = async (dir, label) => {
      spawnDetached(dir, [process.execPath, '-e', `require('fs').appendFileSync(${JSON.stringify(marker)}, 'x'); setTimeout(() => { console.log('killed'); process.exit(137); }, 500)`], partOutFile(dir, label), partPidFile(dir, label));
    };
    expect(await stopGate(w, payload(transcript), { start: dies, waitMs: 50 })).toEqual({ code: 2, stderr: STILL_RUNNING });
    // The run's end waited for: its pid gone, what the next stop judges.
    await until(() => !alive(Number(readFileSync(partPidFile(cwd, 'work'), 'utf-8'))), 'the part killed');
    expect(await stopGate(w, payload(transcript), { start: dies, waitMs: 50 })).toEqual({ code: 2, stderr: 'part: work ended without a verdict: killed' });
    expect(readFileSync(marker, 'utf-8')).toBe('x');
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: part: work ended without a verdict: killed \(checks part\)(?: \(tree \w+\))?$/);
   }, BOUND_MS + 10_000);

  it("never reads the last stop's verdict as a new run's: a run that dies without one is a FAIL naming that", async () => {
    const { cwd, transcript } = await handedOut();
    writeFileSync(join(scratchDir(cwd), 'part-work.json'), JSON.stringify({ pass: false, checks: [{ id: 'out', status: 'FAIL', message: 'stale old failure' }] }));
    const dies: StartPart = async (dir, label) => {
      const p = spawn(process.execPath, ['-e', 'process.exit(137)'], { stdio: 'ignore' });
      writeFileSync(partPidFile(dir, label), String(p.pid));
      await new Promise(r => p.on('close', r));
    };
    expect((await stopGate(w, payload(transcript), { start: dies, waitMs: 2000 })).stderr).toBe('part: work ended without a verdict');
  });

  it('a new hand-out drops a verdict the last attempt left: the new agent\'s first stop runs its own gate', async () => {
    const { cwd } = await handedOut();
    writeFileSync(join(scratchDir(cwd), 'part-work.json'), JSON.stringify({ pass: true, checks: [] }));
    const r = await runStep(w, cwd) as { promptFile: string };
    expect(await stopGate(w, payload(dispatchTranscript(r.promptFile)))).toEqual({ code: 2, stderr: 'out: out.txt missing' });
  });
});

describe('promptFileOf', () => {
  it('reads the first dispatch line from user messages, string or text parts; none or a torn line is nothing', () => {
    const text = (path: string): string => readFileSync(path, 'utf-8');
    expect(promptFileOf(text(dispatchTranscript('/s/prompt-work.txt')))).toBe('/s/prompt-work.txt');
    expect(promptFileOf(text(dispatchTranscript('/s/My Project-1a2b3c4d/prompt-work.txt')))).toBe('/s/My Project-1a2b3c4d/prompt-work.txt');
    const torn = dispatchTranscript('/s/prompt-a.txt');
    appendFileSync(torn, '{"type":"user","mess');
    expect(promptFileOf(text(torn))).toBe('/s/prompt-a.txt');
    expect(promptFileOf('')).toBeUndefined();
  });
});

describe('verify after a Stop hook\'s PASS', () => {
  // The toy workflow whose gate counts its runs in a file outside the tree; `touches` makes the gate write into the tree.
  function counting(touches = false): { w: Workflow; runs: () => number } {
    const log = join(tempDir('xp-runs-'), 'runs');
    const cw: Workflow = { ...w, steps: [w.steps[0], { ...w.steps[1], gate: cwd => {
      appendFileSync(log, 'x');
      if (touches) writeFileSync(join(cwd, 'gate.log'), String(Date.now()));
      return gateOf([{ id: 'out', status: existsSync(join(cwd, 'out.txt')) ? 'PASS' : 'FAIL', message: 'out.txt missing' }]);
    } }] };
    return { w: cw, runs: () => (existsSync(log) ? readFileSync(log, 'utf-8').length : 0) };
  }
  async function passedByHook(cw: Workflow): Promise<string> {
    const cwd = repo();
    const r = await runStep(cw, cwd) as { promptFile: string };
    writeFileSync(join(cwd, 'out.txt'), 'x');
    expect(await stopGate(cw, payload(dispatchTranscript(r.promptFile)))).toEqual({ code: 0, stderr: '' });
    return cwd;
  }

  it('lands on the hook\'s PASS without running the gate again when the tree is the same to the byte', async () => {
    const { w: cw, runs } = counting();
    const cwd = await passedByHook(cw);
    expect(await runStep(cw, cwd, { verify: true })).toEqual({ done: true });
    expect(runs()).toBe(1);
    expect(rows(cwd).at(-1)).toMatch(/ work PASS$/);
  });

  it('runs the gate again when a byte changed after the hook\'s run', async () => {
    const { w: cw, runs } = counting();
    const cwd = await passedByHook(cw);
    writeFileSync(join(cwd, 'out.txt'), 'y');
    expect(await runStep(cw, cwd, { verify: true })).toEqual({ done: true });
    expect(runs()).toBe(2);
  });

  it('runs the gate again when the gate itself wrote into the tree', async () => {
    const { w: cw, runs } = counting(true);
    const cwd = await passedByHook(cw);
    expect(await runStep(cw, cwd, { verify: true })).toEqual({ done: true });
    expect(runs()).toBe(2);
  });

  it('never reuses a PASS whose tree changed during its gate: an edit the gate saw, undone before the land, is judged again', async () => {
    const log = join(tempDir('xp-runs-'), 'runs');
    // The first run sees an agent's edit made while it runs (out.txt written mid-gate); later runs see the tree as it is.
    const cw: Workflow = { ...w, steps: [w.steps[0], { ...w.steps[1], gate: cwd => {
      if (!existsSync(log)) writeFileSync(join(cwd, 'out.txt'), 'edit during the gate');
      appendFileSync(log, 'x');
      return gateOf([{ id: 'out', status: existsSync(join(cwd, 'out.txt')) ? 'PASS' : 'FAIL', message: 'out.txt missing' }]);
    } }] };
    const cwd = repo();
    const r = await runStep(cw, cwd) as { promptFile: string };
    expect(await stopGate(cw, payload(dispatchTranscript(r.promptFile)))).toEqual({ code: 0, stderr: '' });
    rmSync(join(cwd, 'out.txt'));
    await runStep(cw, cwd, { verify: true });
    expect(readFileSync(log, 'utf-8')).toBe('xx');
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: out: out\.txt missing \(checks out\)(?: \(tree \w+\))?$/);
  });

  // A gate that fails once, then passes on the same tree: a crash that does not come back.
  function flaky(): { w: Workflow; runs: () => number } {
    const log = join(tempDir('xp-runs-'), 'runs');
    const runs = (): number => (existsSync(log) ? readFileSync(log, 'utf-8').length : 0);
    const cw: Workflow = { ...w, steps: [w.steps[0], { ...w.steps[1], gate: () => {
      appendFileSync(log, 'x');
      return gateOf([{ id: 'out', status: runs() > 1 ? 'PASS' : 'FAIL', message: 'crashed' }]);
    } }] };
    return { w: cw, runs };
  }

  it('verify never reuses the hook\'s FAIL: a crash that does not come back lands on the same tree', async () => {
    const { w: cw, runs } = flaky();
    const cwd = repo();
    const r = await runStep(cw, cwd) as { promptFile: string };
    expect(await stopGate(cw, payload(dispatchTranscript(r.promptFile)))).toEqual({ code: 2, stderr: 'out: crashed' });
    expect(await runStep(cw, cwd, { verify: true })).toEqual({ done: true });
    expect(runs()).toBe(2);
  });

  it('a second stop on an unchanged tree runs the gate again after a FAIL', async () => {
    const { w: cw, runs } = flaky();
    const cwd = repo();
    const r = await runStep(cw, cwd) as { promptFile: string };
    const transcript = dispatchTranscript(r.promptFile);
    edited(cwd);
    expect(await stopGate(cw, payload(transcript))).toEqual({ code: 2, stderr: 'out: crashed' });
    expect(await stopGate(cw, payload(transcript))).toEqual({ code: 0, stderr: '' });
    expect(runs()).toBe(2);
  });

  it('a changed tree is judged again', async () => {
    const { w: cw, runs } = counting();
    const cwd = repo();
    const r = await runStep(cw, cwd) as { promptFile: string };
    await stopGate(cw, payload(dispatchTranscript(r.promptFile)));
    writeFileSync(join(cwd, 'out.txt'), 'x');
    expect(await runStep(cw, cwd, { verify: true })).toEqual({ done: true });
    expect(runs()).toBe(2);
  });

  it('never reuses the PASS of an earlier attempt: a new hand-out drops it', async () => {
    const { w: cw, runs } = counting();
    const cwd = await passedByHook(cw);
    await runStep(cw, cwd);
    expect(await runStep(cw, cwd, { verify: true })).toEqual({ done: true });
    expect(runs()).toBe(2);
  });
});


describe('the tree id of a gate run', () => {
  it('is taken while another part takes its own: two runs at once, one copy of the index each', () => {
    const cwd = repo();
    mkdirSync(scratchDir(cwd), { recursive: true });
    // Another part mid-`git add` holds its index's lock.
    writeFileSync(join(scratchDir(cwd), 'tree-index.lock'), '');
    expect(treeId(cwd)).toMatch(/^[0-9a-f]{40}$/);
  });

  it('is taken in a project whose .gitignore ignores .xp/, the audit log left out either way', () => {
    const cwd = repo();
    appendRow(cwd, 'x', 'FAIL', 'a row');
    const files = (tree: string): string[] => execFileSync('git', ['ls-tree', '-r', '--name-only', tree], { cwd, encoding: 'utf-8' }).trim().split('\n');
    expect(files(treeId(cwd))).toEqual(['brief/01-x.md']);
    writeFileSync(join(cwd, '.gitignore'), '.xp/\n');
    expect(files(treeId(cwd))).toEqual(['.gitignore', 'brief/01-x.md']);
  });

  it('holds a same-size rewrite made in the second the index was written: its copy of the index keeps the index\'s mtime, so git still checks the content', () => {
    const cwd = repo();
    writeFileSync(join(cwd, 'a.txt'), 'one\n');
    execFileSync('git', ['add', 'a.txt'], { cwd });
    const restore = racyRewrite(cwd, cwd, join(cwd, '.git', 'index'), 'a.txt', 'two\n');
    try {
      expect(execFileSync('git', ['show', `${treeId(cwd)}:a.txt`], { cwd, encoding: 'utf-8' })).toBe('two\n');
    } finally { restore(); }
  });
});

describe('a relayed stop-gate in a boxed checkout', () => {
  // The verb as the relay runs it: in the checkout, the payload on stdin.
  async function relayed(cwd: string, input: string): Promise<number> {
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([input]) as unknown as typeof process.stdin);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const saved = process.cwd();
    process.chdir(cwd);
    try { return await main(w, ['stop-gate', '--no-wait'], {}); } finally { process.chdir(saved); vi.restoreAllMocks(); }
  }
  const boxed = (cwd: string): string => { writeFileSync(join(sandboxDir(cwd), 'plugin'), tempDir('xp-plugin-')); return cwd; };

  it('never runs git in a repository the payload points to: a forged pointer, hand-out and fsmonitor stay unrun', async () => {
    const forged = await handedOut();
    const marker = join(tempDir('xp-mark-'), 'ran');
    const script = join(tempDir('xp-fsmonitor-'), 'fsmonitor.sh');
    writeFileSync(script, `#!/bin/sh\necho ran >> ${marker}\n`, { mode: 0o755 });
    execFileSync('git', ['config', 'core.fsmonitor', script], { cwd: forged.cwd });
    const cwd = boxed(repo());
    const code = await relayed(cwd, payload(forged.transcript));
    expect(existsSync(marker)).toBe(false);
    expect(code).toBe(0);
  });
});

describe('a nested repository the tree did not hold at HEAD', () => {
  // A leftover of a killed run: a repository with a commit of its own, inside the tree.
  const leftover = (cwd: string, at: string): void => {
    mkdirSync(join(cwd, at), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: join(cwd, at) });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'in'], { cwd: join(cwd, at) });
  };
  const gitlinks = (cwd: string, rev: string): string[] => git(cwd, 'ls-tree', '-r', rev).split('\n').filter(l => l.startsWith('160000 '));

  it('is never staged: not in the tree id and not in the engine\'s commit', () => {
    const cwd = repo();
    leftover(cwd, 'tmp.X/n');
    writeFileSync(join(cwd, 'new.txt'), 'new\n');
    expect(gitlinks(cwd, treeId(cwd))).toEqual([]);
    commitAll(cwd, 'land');
    expect(gitlinks(cwd, 'HEAD')).toEqual([]);
    expect(git(cwd, 'show', 'HEAD:new.txt')).toBe('new');
  });

  it('stays tracked, moved on, once HEAD holds it', () => {
    const cwd = repo();
    leftover(cwd, 'sub');
    git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', 'sub');
    git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'sub');
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'two'], { cwd: join(cwd, 'sub') });
    const moved = git(join(cwd, 'sub'), 'rev-parse', 'HEAD');
    expect(gitlinks(cwd, treeId(cwd))).toEqual([`160000 commit ${moved}\tsub`]);
    commitAll(cwd, 'land');
    expect(gitlinks(cwd, 'HEAD')).toEqual([`160000 commit ${moved}\tsub`]);
  });
});
