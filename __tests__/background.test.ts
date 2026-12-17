import { describe, it, expect, vi } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { folder, project } from './helpers/folder.js';
import { until } from './helpers/ready.js';
import { git } from './helpers/repo.js';
import { tempDir } from './helpers/temp-dir.js';
import { background, running, spawnDetached } from '../src/background.js';
import { ROOT } from '../src/cli.js';
import { folderWorkflow } from '../src/folder.js';
import { rows } from '../src/history.js';
import { partOutFile, partPidFile } from '../src/parts.js';
import { alive, scratchDir } from '../src/scratch.js';
import { runStep } from '../src/step.js';

// A command that counts its starts in a marker file, then prints a warning and the engine's line after ms.
const job = (marker: string, ms: number): string[] => [process.execPath, '-e',
  `require('fs').appendFileSync(${JSON.stringify(marker)}, 'x'); setTimeout(() => { console.error('warning: w'); console.log('{"done":true}'); }, ${ms});`];

describe('xp step --bg', () => {
  it('keeps one run per name, so two labels play at once without sharing a pid file', async () => {
    const cwd = tempDir('xp-bg-');
    const a = join(cwd, 'a'); const b = join(cwd, 'b');
    expect(await background(cwd, job(a, 800), 100, 'play-x')).toBe('PENDING\n');
    expect(await background(cwd, job(b, 800), 100, 'play-y')).toBe('PENDING\n');
    expect(existsSync(join(scratchDir(cwd), 'play-x.pid')) && existsSync(join(scratchDir(cwd), 'play-y.pid'))).toBe(true);
    expect(await background(cwd, job(a, 800), 10_000, 'play-x')).toBe('warning: w\n{"done":true}\n');
    expect(await background(cwd, job(b, 800), 10_000, 'play-y')).toBe('warning: w\n{"done":true}\n');
    expect([readFileSync(a, 'utf-8'), readFileSync(b, 'utf-8')]).toEqual(['x', 'x']);
  });

  it("a detached run's stdout ends its answer", async () => {
    const cwd = tempDir('xp-bg-');
    const answer = await background(cwd, ['sh', '-c', 'echo warn >&2; echo "{\\"ok\\":1}"'], 5000);
    expect(answer.trimEnd().split('\n').pop()).toBe('{"ok":1}');
    expect(answer).toContain('warn');
  });

  it('a run that prints and then fails keeps its cause', async () => {
    const cwd = tempDir('xp-bg-');
    const answer = await background(cwd, ['sh', '-c', 'echo PASS row; echo boom >&2; exit 1'], 5000);
    expect(answer).toContain('PASS row');
    expect(answer).toContain('boom');
  });

  it('a detached run that prints only to stderr answers with it', async () => {
    const cwd = tempDir('xp-bg-');
    expect(await background(cwd, ['sh', '-c', 'echo boom >&2; exit 1'], 5000)).toBe('boom\n');
  });

  it('runs the command detached and prints its answer once it ends', async () => {
    const cwd = tempDir('xp-bg-');
    const marker = join(tempDir('xp-bg-mark-'), 'starts');
    expect(await background(cwd, job(marker, 50), 10_000)).toBe('warning: w\n{"done":true}\n');
  });

  it('answers PENDING while the run lasts; the next call waits for that run, never starts a second', async () => {
    const cwd = tempDir('xp-bg-');
    const marker = join(tempDir('xp-bg-mark-'), 'starts');
    expect(await background(cwd, job(marker, 800), 100)).toBe('PENDING\n');
    expect(await background(cwd, job(marker, 800), 10_000)).toBe('warning: w\n{"done":true}\n');
    expect(readFileSync(marker, 'utf-8')).toBe('x');
  });

  it('a finished run nobody read is the next call\'s answer; after it is read, a call starts afresh', async () => {
    const cwd = tempDir('xp-bg-');
    const marker = join(tempDir('xp-bg-mark-'), 'starts');
    expect(await background(cwd, job(marker, 50), 0)).toBe('PENDING\n');
    await vi.waitFor(() => expect(running(cwd)).toBe(false), { timeout: 10_000 });
    expect(await background(cwd, job(marker, 50), 0)).toBe('warning: w\n{"done":true}\n');
    expect(readFileSync(marker, 'utf-8')).toBe('x');
    expect(await background(cwd, job(marker, 50), 10_000)).toBe('warning: w\n{"done":true}\n');
    expect(readFileSync(marker, 'utf-8')).toBe('xx');
  });

  // A real step on a folder whose gate sleeps until the file `go` is committed, its gate's pid noted.
  const slow = (): { cwd: string; step: string[]; gate: () => number } => {
    const cwd = project();
    const note = join(tempDir('xp-bg-gate-'), 'pid');
    const dir = folder({ name: 'hi', briefs: 'briefs', sandbox: false, steps: [{ name: 'check', gate: `test -e go && exit 0; echo $$ > ${note}; sleep 60; echo old` }, { name: 'stop', gate: 'false' }] });
    spawnSync(process.execPath, [join(ROOT, 'dist', 'cli.js'), dir, 'mark'], { cwd });
    return { cwd, step: [process.execPath, join(ROOT, 'dist', 'cli.js'), dir, 'step'], gate: () => existsSync(note) ? Number(readFileSync(note, 'utf-8')) : 0 };
  };

  it('ends a run whose gate judges a tree that is gone, its gate with it, and starts afresh: no row of the old one', async () => {
    const { cwd, step, gate } = slow();
    expect(await background(cwd, step, 0)).toBe('PENDING\n');
    await until(() => gate() > 0, 'the gate runs');
    const old = gate();
    // The same tree: the run is waited for.
    expect(await background(cwd, step, 300)).toBe('PENDING\n');
    expect(alive(old)).toBe(true);
    writeFileSync(join(cwd, 'go'), '');
    git(cwd, 'add', 'go');
    git(cwd, 'commit', '-q', '-m', 'a change round');
    expect(await background(cwd, step, 20_000)).toContain('"halt":"stop FAIL');
    expect(alive(old)).toBe(false);
    expect(rows(cwd).map(r => r.split(' ').slice(1, 3).join(' '))).toEqual(['check PASS', '01-hi HALT:']);
  });

  it('never signals a process that did not mark itself as the run: another\'s under a reused pid is waited for', async () => {
    const cwd = project();
    const other = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
    try {
      writeFileSync(join(scratchDir(cwd), 'bg.pid'), String(other.pid));
      writeFileSync(join(scratchDir(cwd), `judging-${other.pid}`), JSON.stringify({ born: 'another', on: 'gone' }));
      expect(await background(cwd, ['true'], 300)).toBe('PENDING\n');
      expect(alive(other.pid as number)).toBe(true);
    } finally { other.kill(); }
  });

  it('a hand-out ends the Stop hook\'s gate a stopped drive left, whose verdict it drops', async () => {
    const cwd = project();
    const note = join(tempDir('xp-bg-gate-'), 'pid');
    const dir = folder({ name: 'hi', briefs: 'briefs', sandbox: false, steps: [{ name: 'draft', prompt: 'p.md', gate: `echo $$ > ${note}; sleep 60` }] }, { 'p.md': 'x' });
    const w = folderWorkflow(dir, { agent: 'a', checkout: cwd });
    expect(await runStep(w, cwd)).toMatchObject({ step: 'draft' });
    spawnDetached(cwd, [process.execPath, join(ROOT, 'dist', 'cli.js'), dir, 'part', 'draft'], partOutFile(cwd, 'draft'), partPidFile(cwd, 'draft'));
    await until(() => existsSync(note) && readFileSync(note, 'utf-8') !== '', 'the gate runs');
    const start = Date.now();
    expect(await runStep(w, cwd)).toMatchObject({ step: 'draft', attempt: 0 });
    expect(Date.now() - start).toBeLessThan(20_000);
    expect(alive(Number(readFileSync(note, 'utf-8')))).toBe(false);
  });

  it('a killed run that left no output is no answer: the call starts afresh', async () => {
    const cwd = tempDir('xp-bg-');
    const marker = join(tempDir('xp-bg-mark-'), 'starts');
    writeFileSync(join(scratchDir(cwd), 'bg.pid'), String(spawnSync(process.execPath, ['-e', '']).pid));
    writeFileSync(join(scratchDir(cwd), 'bg.out'), '');
    expect(await background(cwd, job(marker, 50), 10_000)).toBe('warning: w\n{"done":true}\n');
    expect(readFileSync(marker, 'utf-8')).toBe('x');
  });
});
