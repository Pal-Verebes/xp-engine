// The engine's two headless verbs: `run` (the loop, every agent dispatched by the engine) and `play <label>` (one pending dispatch, for a session's driver).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo, toyBrief } from './helpers/repo.js';
import { playVerb, runVerb } from '../src/headless.js';
import { usageNoted } from '../src/artifacts.js';
import { runStep } from '../src/step.js';
import { consecutiveFails, isHalt, lastHalt, rows } from '../src/history.js';
import { appendUsageRow, tokensSpent } from '../src/usage.js';
import { gateOf, type Workflow } from '../src/workflow.js';
import { fakeRuntime } from './helpers/runtime.js';
import { tempDir } from './helpers/temp-dir.js';
import { startSandbox, stopSandbox } from '../src/sandbox.js';
import type { Runner } from '../src/harness.js';

const PLUGIN = { dir: join(import.meta.dirname, '..'), stopGate: 'xp-engine stop-gate' };
const out = () => vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
const err = () => vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

// One agent step on Codex whose gate wants out.txt; the fake harness writes it and reports one turn.
const w = (harness = 'codex'): Workflow => ({
  name: 'xp', brief: toyBrief('work'),
  steps: [
    { name: 'ready', gate: () => gateOf([]) },
    { name: 'work', agent: 'xp-engine:agent', harness, context: () => 'Write out.txt.', gate: cwd => gateOf([{ id: 'out', status: existsSync(join(cwd, 'out.txt')) ? 'PASS' : 'FAIL', message: 'out.txt missing' }]) },
  ],
});
const turn = '{"type":"turn.completed","usage":{"input_tokens":30,"cached_input_tokens":10,"output_tokens":5}}\n';
const fake = (): { run: Runner; argv: string[][] } => {
  const argv: string[][] = [];
  return { argv, run: (a, cwd) => { argv.push(a); writeFileSync(join(cwd, 'out.txt'), 'x'); return { code: 0, stderr: '', stdout: turn }; } };
};

describe('play <label>', () => {
  afterEach(() => vi.restoreAllMocks());

  it('runs the pending dispatch of the label on its harness, notes its usage, and prints played; verify then lands it', async () => {
    const cwd = repo();
    const o = out();
    const workflow = w();
    expect(await runStep(workflow, cwd)).toMatchObject({ step: 'work', harness: 'codex' });
    const f = fake();
    expect(await playVerb(() => workflow, PLUGIN, f.run)(['work'], cwd)).toBe(0);
    expect(o.mock.calls.at(-1)?.[0]).toBe('{"played":"work"}\n');
    expect(f.argv[0].slice(0, 2)).toEqual(['codex', 'exec']);
    expect(usageNoted(cwd, 'work')).toMatchObject({ model: 'codex default', input: 20, cacheRead: 10, output: 5 });
    expect(await runStep(workflow, cwd, { verify: true })).toEqual({ done: true });
  });

  it('exits 2 naming the label when nothing of that label is pending, a deterministic unit included', async () => {
    const cwd = repo();
    out();
    const e = err();
    const workflow = w();
    expect(await playVerb(() => workflow, PLUGIN, fake().run)(['work'], cwd)).toBe(2);
    expect(e.mock.calls.at(-1)?.[0]).toBe('no pending hand-out for work\n');
    await runStep(workflow, cwd);
    expect(await playVerb(() => workflow, PLUGIN, fake().run)(['ready'], cwd)).toBe(2);
    expect(e.mock.calls.at(-1)?.[0]).toBe('no pending hand-out for ready\n');
  });

  it('exits 2 with the harness\'s message when its process fails, counting no attempt', async () => {
    const cwd = repo();
    out();
    const e = err();
    const workflow = w();
    await runStep(workflow, cwd);
    expect(await playVerb(() => workflow, PLUGIN, () => ({ code: 1, stderr: 'Not logged in' }))(['work'], cwd)).toBe(2);
    expect(e.mock.calls.at(-1)?.[0]).toBe('work: codex exited 1: Not logged in\n');
  });

  it('records a halt when the harness fails', async () => {
    const cwd = repo();
    out();
    err();
    const workflow = w();
    await runStep(workflow, cwd);
    const brief = workflow.brief(cwd) as string;
    appendUsageRow(cwd, { ts: '2000-01-01T00:00:00.000Z', brief, step: 'work', status: 'FAIL', model: 'm', input: 9, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, durationMs: 1 });
    expect(await playVerb(() => workflow, PLUGIN, () => ({ code: 1, stderr: 'Not logged in' }))(['work'], cwd)).toBe(2);
    const last = rows(cwd).at(-1) as string;
    expect(isHalt(last)).toBe(true);
    expect(last).toContain(' work HALT: work on codex: work: codex exited 1: Not logged in');
    expect(tokensSpent(cwd, brief, lastHalt(cwd) as string)).toBe(0);
    expect(consecutiveFails(cwd, 'work')).toBe(0);
  });

  it('refuses to play a step whose harness has no login in the box, before its process starts', async () => {
    fakeRuntime();
    vi.stubEnv('HOME', tempDir('xp-home-'));
    for (const n of ['OPENAI_API_KEY', 'CODEX_API_KEY']) vi.stubEnv(n, undefined as unknown as string);
    const cwd = repo();
    out();
    const e = err();
    const workflow: Workflow = { ...w(), sandbox: () => ({ image: 'img:1' }) };
    startSandbox(workflow, cwd, PLUGIN.dir);
    try {
      await runStep(workflow, cwd);
      const f = fake();
      expect(await playVerb(() => workflow, PLUGIN, f.run)(['work'], cwd)).toBe(2);
      expect(String(e.mock.calls.at(-1)?.[0])).toMatch(/^work: no login for codex: set CODEX_API_KEY or OPENAI_API_KEY in the terminal you start from, or log in once inside the sandbox/);
      expect(f.argv).toEqual([]);
    } finally { stopSandbox(cwd); vi.unstubAllEnvs(); }
  });

  it('wants one label and at most --bg', async () => {
    const e = err();
    expect(await playVerb(() => w(), PLUGIN, fake().run)([], repo())).toBe(2);
    expect(await playVerb(() => w(), PLUGIN, fake().run)(['a', 'b'], repo())).toBe(2);
    expect(await playVerb(() => w(), PLUGIN, fake().run)(['a', '--x'], repo())).toBe(2);
    expect(e.mock.calls.map(c => c[0])).toEqual(Array(3).fill('Usage: play <label> [--bg]\n'));
  });
});

describe('run', () => {
  afterEach(() => vi.restoreAllMocks());

  it('drives every agent through the plugin\'s harness play and exits 0 on done', async () => {
    const cwd = repo();
    const o = out();
    const f = fake();
    expect(await runVerb(() => w(), PLUGIN, f.run)([], cwd)).toBe(0);
    expect(o.mock.calls.at(-1)?.[0]).toBe('{"done":true}\n');
    expect(f.argv).toHaveLength(1);
  });

  it('drives past fifty dispatch rounds to done: only the tiers bound a run', async () => {
    const steps = Array.from({ length: 51 }, (_, i) => ({ name: `s${i}`, agent: 'xp-engine:agent', harness: 'codex', context: () => 'Write out.txt.', gate: () => gateOf([]) }));
    out();
    const f = fake();
    expect(await runVerb(() => ({ name: 'xp', brief: toyBrief('s50'), steps }), PLUGIN, f.run)([], repo())).toBe(0);
    expect(f.argv).toHaveLength(51);
  }, 60_000);

  it('puts every unit that names no harness on --harness, exits 1 on a halt and 2 when a harness cannot run', async () => {
    out();
    const e = err();
    const f = fake();
    // The step names codex: --harness opencode does not move it.
    expect(await runVerb(() => w(), PLUGIN, f.run)(['--harness', 'opencode'], repo())).toBe(0);
    expect(f.argv[0][0]).toBe('codex');
    // The step names no harness: --harness opencode takes it.
    const bare: Workflow = { ...w(), steps: w().steps.map(s => ({ ...s, harness: undefined })) };
    const g = fake();
    expect(await runVerb(() => bare, PLUGIN, g.run)(['--harness', 'opencode'], repo())).toBe(0);
    expect(g.argv[0][0]).toBe('opencode');
    expect(await runVerb(() => w(), PLUGIN, () => ({ code: 1, stderr: 'Not logged in' }))([], repo())).toBe(2);
    expect(e.mock.calls.at(-1)?.[0]).toBe('work: codex exited 1: Not logged in\n');
    expect(await runVerb(() => w('nope'), PLUGIN, fake().run)([], repo())).toBe(1);
  });

  it('refuses any argument but --bg and --harness <name>', async () => {
    const e = err();
    expect(await runVerb(() => w(), PLUGIN, fake().run)(['--x'], repo())).toBe(2);
    expect(await runVerb(() => w(), PLUGIN, fake().run)(['--harness'], repo())).toBe(2);
    expect(await runVerb(() => w(), PLUGIN, fake().run)(['--harness', '--bg'], repo())).toBe(2);
    expect(await runVerb(() => w(), PLUGIN, fake().run)(['--bg', '--harness'], repo())).toBe(2);
    expect(e.mock.calls.map(c => c[0])).toEqual(Array(4).fill('Usage: run [--bg] [--harness <name>]\n'));
  });
});
