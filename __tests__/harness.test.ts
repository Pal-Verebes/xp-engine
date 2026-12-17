import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { posixPath } from '../src/os.js';
import { repo, toyBrief } from './helpers/repo.js';
import { parted } from './helpers/parted.js';
import { COMMAND_BOUND_MS } from '../src/claude-code.js';
import { modelFor } from '../src/gate.js';
import { harnesses, harnessOf } from '../src/harness.js';
import { runStep } from '../src/step.js';
import { addressed, gateOf, onHarness, type Step, type Workflow } from '../src/workflow.js';

const w = (harness?: string): Workflow => ({
  name: 'xp', brief: toyBrief('work'),
  steps: [
    { name: 'ready', gate: () => gateOf([]) },
    { name: 'work', agent: 'toy', harness, context: () => 'Write out.txt.', gate: cwd => gateOf([{ id: 'out', status: existsSync(join(cwd, 'out.txt')) ? 'PASS' : 'FAIL', message: 'out.txt missing' }]) },
  ],
});
const promptOf = (r: unknown): string => readFileSync((r as { promptFile: string }).promptFile, 'utf-8');

describe('harnesses', () => {
  it('hands out a step on its harness: named in the line, its preamble, no model when the harness has no default', async () => {
    const cwd = repo();
    const r = await runStep(w('codex'), cwd);
    expect(r).toEqual({ step: 'work', agent: 'toy', attempt: 0, promptFile: expect.stringMatching(/prompt-work\.txt$/), harness: 'codex' });
    expect(promptOf(r)).toContain(`Your project working directory is ${posixPath(cwd)}.`);
    expect(promptOf(r)).not.toContain('Edit tool');
  });

  it('keeps a step that names no harness on Claude Code: sonnet, the Edit-tool preamble, no harness in the line', async () => {
    const r = await runStep(w(), repo());
    expect(r).toEqual({ step: 'work', agent: 'toy', model: 'sonnet', attempt: 0, promptFile: expect.any(String) });
    expect(promptOf(r)).toContain('Edit tool');
  });

  it('gives an agent on Claude Code a way out when Read refuses a file as binary: an in-place Bash edit', async () => {
    expect(promptOf(await runStep(w(), repo()))).toContain('Where Read refuses a file as binary, change it in place with Bash, touching only the lines you change.');
  });

  it('tells an agent on Claude Code to wait in the foreground, and no other harness', async () => {
    const line = `Run a long command in the foreground with \`timeout: ${COMMAND_BOUND_MS}\`; never put a command in the background and poll it (no \`pgrep\` or \`sleep\` loop).`;
    expect(promptOf(await runStep(w(), repo()))).toContain(line);
    expect(promptOf(await runStep(w('codex'), repo()))).not.toContain('timeout: ');
    expect(promptOf(await runStep(w('opencode'), repo()))).not.toContain('timeout: ');
  });

  it('escalates within the step\'s harness: its escalation model, else the harness\'s, else the step\'s, else none', () => {
    const s = (over: Partial<Step>): Step => ({ name: 'x', ...over });
    expect(modelFor(s({ harness: 'codex' }), 3)).toBeUndefined();
    expect(modelFor(s({ harness: 'codex', model: 'gpt-5', escalation: 'gpt-5-pro' }), 3)).toBe('gpt-5-pro');
    // A harness with no escalation of its own keeps the step's model, never its program's default.
    expect(modelFor(s({ harness: 'codex', model: 'gpt-5' }), 3)).toBe('gpt-5');
    expect(modelFor(s({}), 0)).toBe('sonnet');
    expect(modelFor(s({}), 3)).toBe('opus');
  });

  it('halts the hand-out on an unknown harness, naming the known ones', async () => {
    expect(await runStep(w('nope'), repo())).toEqual({ halt: 'work: unknown harness "nope": one of claude, codex, opencode (a harness of your own is .xp-engine/harnesses/<name>.mjs, committed)' });
  });

  it('names a part\'s harness in its parts entry', async () => {
    const cwd = repo();
    const r = await runStep(parted({ b: { harness: 'codex' } }), cwd) as { parts: object[] };
    expect(r.parts[1]).toEqual({ part: 'b', agent: 'toy-b', attempt: 0, promptFile: expect.any(String), harness: 'codex' });
  });

  it('builds each harness\'s command line for one dispatch', () => {
    const d = { promptFile: '/s/prompt-work.txt', cwd: '/p', agent: 'xp-engine:agent', model: 'm1' };
    expect(harnessOf('codex').command(d)).toEqual(['codex', 'exec', 'Read /s/prompt-work.txt and follow it exactly as your task.', '-C', '/p', '-m', 'm1', '--sandbox', 'workspace-write', '--json']);
    expect(harnessOf('opencode').command({ ...d, model: undefined })).toEqual(['opencode', 'run', 'Read /s/prompt-work.txt and follow it exactly as your task.', '--dir', '/p', '--auto', '--format', 'json']);
    // opencode takes an agent of its own by a bare name (`.opencode/agents/<name>.md`); a plugin's agent, with its colon, is Claude Code's and is not passed.
    expect(harnessOf('opencode').command({ ...d, agent: 'my-agent', model: undefined })).toEqual(['opencode', 'run', 'Read /s/prompt-work.txt and follow it exactly as your task.', '--dir', '/p', '--agent', 'my-agent', '--auto', '--format', 'json']);
    expect(harnessOf('codex').command({ ...d, agent: 'my-agent' })).not.toContain('my-agent');
    const c = harnessOf('claude').command(d);
    expect(c.slice(0, 5)).toEqual(['claude', '-p', 'Read /s/prompt-work.txt with the Read tool and follow it exactly as your task.', '--agent', 'xp-engine:agent']);
    expect(c.slice(c.indexOf('--model'), c.indexOf('--model') + 2)).toEqual(['--model', 'm1']);
    expect(c.slice(-2)).toEqual(['--permission-mode', 'bypassPermissions']);
    expect(c).not.toContain('--plugin-dir');
    const p = harnessOf('claude').command({ ...d, plugin: { dir: '/e', stopGate: '"/e/bin/xp-engine" stop-gate' } });
    expect(p.slice(p.indexOf('--plugin-dir'), p.indexOf('--plugin-dir') + 2)).toEqual(['--plugin-dir', '/e']);
    const settings = JSON.parse(p[p.indexOf('--settings') + 1]) as { hooks: { Stop: { hooks: { command: string }[] }[] } };
    expect(settings.hooks.Stop[0].hooks[0].command).toBe('"/e/bin/xp-engine" stop-gate');
  });

  it('reads each harness\'s usage from its process output: tokens by kind, the model passed or the harness default', () => {
    const codexOut = '{"type":"thread.started","thread_id":"t"}\n{"type":"turn.started"}\n{"type":"turn.completed","usage":{"input_tokens":24763,"cached_input_tokens":24448,"cache_write_input_tokens":10,"output_tokens":122,"reasoning_output_tokens":0}}\n';
    expect(harnessOf('codex').usage?.(codexOut, 'gpt-5')).toEqual({ model: 'gpt-5', input: 315, cacheWrite5m: 10, cacheWrite1h: 0, cacheRead: 24448, output: 122, durationMs: 0 });
    // Reasoning tokens are output: billed as such, and twice the visible output on a real run.
    const finish = (i: number, o: number, w: number, r: number, reasoning = 0): string => JSON.stringify({ type: 'step_finish', part: { type: 'step-finish', tokens: { total: i + o + reasoning, input: i, output: o, reasoning, cache: { write: w, read: r } }, cost: 0 } });
    expect(harnessOf('opencode').usage?.(`${finish(100, 5, 0, 0)}\n{"type":"text","part":{"text":"x"}}\n${finish(200, 10, 20, 50, 3)}\n`, undefined)).toEqual({ model: 'opencode default', input: 300, cacheWrite5m: 20, cacheWrite1h: 0, cacheRead: 50, output: 18, durationMs: 0 });
    expect(harnessOf('codex').usage?.('{"type":"turn.failed","error":{"message":"x"}}\n', 'gpt-5')).toBeUndefined();
    expect(harnessOf('opencode').usage?.('not json\n', undefined)).toBeUndefined();
    expect(harnessOf('claude').usage).toBeUndefined();
  });

  it('reads the session each harness started from its output, and continues it on the next attempt, told to read the prompt again', () => {
    const codexOut = '{"type":"thread.started","thread_id":"0199a213-81c0-7800-8aa1-bbab2a035a53"}\n{"type":"turn.started"}\n';
    expect(harnessOf('codex').session?.(codexOut)).toBe('0199a213-81c0-7800-8aa1-bbab2a035a53');
    expect(harnessOf('opencode').session?.('{"type":"step_start","sessionID":"ses_1","part":{}}\n')).toBe('ses_1');
    expect(harnessOf('opencode').session?.('nothing\n')).toBeUndefined();
    expect(harnessOf('claude').session).toBeUndefined();
    const d = { promptFile: '/s/prompt-work.txt', cwd: '/p', agent: 'xp-engine:agent', model: undefined, session: 'ses_1' };
    expect(harnessOf('opencode').command(d)).toEqual(['opencode', 'run', 'Read /s/prompt-work.txt again: it may have changed since you last read it. Follow it exactly as your task.', '--dir', '/p', '--auto', '--format', 'json', '--session', 'ses_1']);
    // `codex exec resume` takes no -C and no --sandbox: the thread keeps the directory and the policy it started with.
    expect(harnessOf('codex').command({ ...d, session: 'u-1' })).toEqual(['codex', 'exec', 'resume', 'u-1', 'Read /s/prompt-work.txt again: it may have changed since you last read it. Follow it exactly as your task.', '--json']);
  });

  it('onHarness puts every agent unit that names no harness on the given one, and keeps one that does', () => {
    const w = onHarness(parted({ b: { harness: 'codex' } }), 'opencode');
    expect((w.steps[1].parts as Step[]).map(p => p.harness)).toEqual(['opencode', 'codex', undefined]);
    expect(w.steps[0].harness).toBeUndefined();
    expect(onHarness(parted(), undefined).steps[1].parts?.map(p => p.harness)).toEqual([undefined, undefined, undefined]);
  });

  it('addressed puts each labelled agent unit on the harness, model and agent its address names, and leaves the rest', () => {
    // parted(): `ready` (deterministic), then `check` with the parts a (agent, model haiku), b (agent) and m (deterministic).
    const w = addressed(parted(), { 'check/b': { harness: 'codex', model: 'gpt-5' }, 'check/a': { agent: 'mine:a' }, ready: { harness: 'opencode' }, 'check/m': { harness: 'opencode' } });
    expect((w.steps[1].parts as Step[]).map(x => [x.harness, x.model])).toEqual([[undefined, 'haiku'], ['codex', 'gpt-5'], [undefined, undefined]]);
    // An address may name the agent too: the project's own replaces the workflow's.
    expect((w.steps[1].parts as Step[]).map(x => x.agent)).toEqual(['mine:a', 'toy-b', undefined]);
    // A deterministic unit addressed in vain: unchanged.
    expect(w.steps[0].harness).toBeUndefined();
    // onHarness after addressed fills only what the map left unnamed.
    expect((onHarness(w, 'opencode').steps[1].parts as Step[]).map(x => x.harness)).toEqual(['opencode', 'codex', undefined]);
  });
});
