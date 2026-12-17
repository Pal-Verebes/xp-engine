import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { repo } from './helpers/repo.js';
import { parted } from './helpers/parted.js';
import { readStopPayload } from '../src/claude-code.js';
import { execRunner, harnessPlay, type Runner } from '../src/harness.js';
import { rows } from '../src/history.js';
import { drive } from '../src/step.js';
import { readUsageRows } from '../src/usage.js';
import { usageNoted } from '../src/artifacts.js';
import { tempDir } from './helpers/temp-dir.js';

// A fake harness process: records its argv and writes the file the dispatched part's gate wants.
function fake(): { run: Runner; calls: string[][] } {
  const calls: string[][] = [];
  const run: Runner = (argv, cwd) => {
    calls.push(argv);
    const sentence = argv.find(a => a.includes('prompt-')) as string;
    writeFileSync(join(cwd, sentence.includes('%2Fa') ? 'a.txt' : 'b.txt'), 'x');
    return { code: 0, stderr: '', stdout: '' };
  };
  return { run, calls };
}

// The prompt file a dispatch sentence names, and the label it was written for.
const promptOf = (argv: string[]): { path: string; label: string } => {
  const path = (argv.find(a => a.includes('prompt-')) as string).match(/\S+prompt-\S+\.txt/)?.[0] as string;
  return { path, label: decodeURIComponent(path.match(/prompt-(\S+)\.txt/)?.[1] as string) };
};

// A plugin directory with one agent file, frontmatter and a body.
function pluginWith(agent: string, body: string): { dir: string; stopGate: string } {
  const dir = tempDir('xp-engine-plugin-');
  mkdirSync(join(dir, 'agents'));
  writeFileSync(join(dir, 'agents', `${agent}.md`), `---\nname: ${agent}\ntools: Read, Edit\n---\n\n${body}\n`);
  return { dir, stopGate: 'x stop-gate' };
}

const STEP_FINISH = JSON.stringify({ type: 'step_finish', part: { type: 'step-finish', tokens: { total: 105, input: 100, output: 5, reasoning: 0, cache: { write: 0, read: 0 } }, cost: 0 } }) + '\n';

describe('harnessPlay', () => {
  const mark = process.env.CLAUDECODE;
  afterEach(() => { if (mark === undefined) delete process.env.CLAUDECODE; else process.env.CLAUDECODE = mark; });

  it('plays each dispatch on its own harness and lands the workflow', async () => {
    const { run, calls } = fake();
    expect(await drive(parted({ a: { harness: 'codex', model: undefined } }), repo(), harnessPlay({ run }))).toEqual({ done: true });
    expect(calls.map(c => c[0]).sort()).toEqual(['claude', 'codex']);
    expect(calls.find(c => c[0] === 'codex')).not.toContain('-m');
    const claude = calls.find(c => c[0] === 'claude') as string[];
    expect(claude.slice(claude.indexOf('--agent'), claude.indexOf('--agent') + 2)).toEqual(['--agent', 'toy-b']);
    expect(claude.slice(claude.indexOf('--model'), claude.indexOf('--model') + 2)).toEqual(['--model', 'sonnet']);
  });

  it('sends the prompt as the workflow wrote it to a harness that loads no agents, and notes its usage for the ledger', async () => {
    const cwd = repo();
    const plugin = pluginWith('toy-a', 'You are the toy. Write what you are told.');
    const prompts: Record<string, string> = {};
    const run: Runner = (argv, dir) => {
      const { path, label } = promptOf(argv);
      prompts[label] = readFileSync(path, 'utf-8');
      writeFileSync(join(dir, label.endsWith('/a') ? 'a.txt' : 'b.txt'), 'x');
      return { code: 0, stderr: '', stdout: argv[0] === 'opencode' ? STEP_FINISH : '' };
    };
    expect(await drive(parted({ a: { harness: 'opencode', model: undefined } }), cwd, harnessPlay({ run, plugin }))).toEqual({ done: true });
    // The prompt goes as the workflow wrote it: a role is the workflow's to add, never the engine's.
    expect(prompts['check/a']).not.toContain('You are the toy');
    expect(prompts['check/a'].startsWith('=== TASK ===')).toBe(true);
    expect(prompts['check/a']).toContain('Write a.txt.');
    const usage = readUsageRows(cwd);
    expect(usage.map(u => u.step)).toEqual(['check/a']);
    expect(usage[0]).toMatchObject({ status: 'PASS', model: 'opencode default', input: 100, output: 5, cacheRead: 0 });
    expect(usage[0].durationMs).toBeGreaterThanOrEqual(0);
  });

  it('continues the first attempt\'s session on a retry, and starts afresh after the step lands', async () => {
    const cwd = repo();
    const plugin = pluginWith('toy-a', 'You are the toy.');
    const calls: { argv: string[]; prompt: string }[] = [];
    let attempts = 0;
    const run: Runner = (argv, dir) => {
      const { path, label } = promptOf(argv);
      calls.push({ argv, prompt: readFileSync(path, 'utf-8') });
      // The opencode part fails its gate once (no file), then writes it; the claude part writes at once.
      if (label.endsWith('/a')) { attempts++; if (attempts > 1) writeFileSync(join(dir, 'a.txt'), 'x'); } else writeFileSync(join(dir, 'b.txt'), 'x');
      return { code: 0, stderr: '', stdout: argv[0] === 'opencode' ? `{"type":"step_start","sessionID":"ses_${attempts}","part":{}}\n${STEP_FINISH}` : '' };
    };
    expect(await drive(parted({ a: { harness: 'opencode', model: undefined } }), cwd, harnessPlay({ run, plugin }))).toEqual({ done: true });
    const oc = calls.filter(c => c.argv[0] === 'opencode');
    expect(oc).toHaveLength(2);
    expect(oc[0].argv).not.toContain('--session');
    expect(oc[1].argv.slice(-2)).toEqual(['--session', 'ses_1']);
    expect(oc[0].prompt.startsWith('=== TASK ===')).toBe(true);
    expect(oc[1].prompt).toContain('PREVIOUS ATTEMPT FAILED THE GATE');
    expect(readUsageRows(cwd).map(u => [u.step, u.status])).toEqual([['check/a', 'FAIL'], ['check/a', 'PASS']]);
  });

  it('echoes what a harness without a usage reader printed, so a headless Claude Code agent is still seen', async () => {
    const seen: string[] = [];
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((s: string | Uint8Array) => { seen.push(String(s)); return true; });
    try {
      const run: Runner = (argv, dir) => { writeFileSync(join(dir, promptOf(argv).label.endsWith('/a') ? 'a.txt' : 'b.txt'), 'x'); return { code: 0, stderr: '', stdout: argv[0] === 'claude' ? 'Changed: b.txt\n' : STEP_FINISH }; };
      expect(await drive(parted({ a: { harness: 'opencode', model: undefined } }), repo(), harnessPlay({ run }))).toEqual({ done: true });
    } finally { spy.mockRestore(); }
    expect(seen).toEqual(['Changed: b.txt\n']);
  });

  it('stops the run when a harness process fails, counting no attempt', async () => {
    const cwd = repo();
    const run: Runner = () => ({ code: 1, stderr: 'not logged in\n', stdout: '' });
    await expect(drive(parted(), cwd, harnessPlay({ run }))).rejects.toThrow(/^check\/a: claude exited 1: not logged in$/);
    expect(rows(cwd).filter(r => r.includes(' FAIL'))).toEqual([]);
  });

  // A CLI that prints its reason on stdout and nothing on stderr.
  it('names a failed process\'s stdout tail when its stderr is empty, and notes the usage it printed first', async () => {
    const cwd = repo();
    const run: Runner = () => ({ code: 1, stderr: '', stdout: `${STEP_FINISH}Invalid API key\n` });
    await expect(drive(parted({ a: { harness: 'opencode', model: undefined } }), cwd, harnessPlay({ run }))).rejects.toThrow(/^check\/a: opencode exited 1: .*Invalid API key$/);
    expect(usageNoted(cwd, 'check/a')).toMatchObject({ input: 100, output: 5 });
  });

  // The tests run inside a session; the runner's own guard is tested below, the rest with the mark cleared.
  const outsideSession = <T>(fn: () => T): T => {
    const mark = process.env.CLAUDECODE;
    delete process.env.CLAUDECODE;
    try { return fn(); } finally { if (mark !== undefined) process.env.CLAUDECODE = mark; }
  };

  it('refuses to start Claude Code from inside a Claude Code session, without running anything', () => {
    process.env.CLAUDECODE = '1';
    expect(execRunner(['claude', '-p', 'x'], tmpdir())).toEqual({ code: 1, stderr: 'Claude Code headless inside a Claude Code session: drive it in the session with the run skill of the plugin; the headless verb is for a terminal or CI' });
  });

  it('starts any other harness from inside a Claude Code session: a session plays its non-Claude steps', () => {
    process.env.CLAUDECODE = '1';
    expect(execRunner(['node', '-e', 'process.exit(0)'], tmpdir())).toEqual({ code: 0, stderr: '', stdout: '' });
  });

  it('returns what the harness wrote to stdout, for the harnesses that report their usage there', () => {
    expect(outsideSession(() => execRunner(['node', '-e', "process.stdout.write('{\"type\":\"x\"}')"], tmpdir()))).toEqual({ code: 0, stderr: '', stdout: '{"type":"x"}' });
  });

  it('answers 127 with the reason for a harness CLI that is not installed', () => {
    expect(outsideSession(() => execRunner(['no-such-harness-cli'], tmpdir()))).toMatchObject({ code: 127, stderr: expect.stringContaining('not found') });
  });

  it('starts a harness CLI that is a sh script on PATH, its arguments exact: npm installs one so on Windows', () => {
    const bin = tempDir('xp-engine-bin-');
    writeFileSync(join(bin, 'fake-cli'), '#!/bin/sh\nprintf "%s|" "$@"\n', { mode: 0o755 });
    vi.stubEnv(Object.keys(process.env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH', `${bin}${delimiter}${process.env.PATH}`);
    try {
      expect(outsideSession(() => execRunner(['fake-cli', 'run', 'Read C:/p/prompt.md and follow it', '-m', 'a/b'], tmpdir()))).toEqual({ code: 0, stderr: '', stdout: 'run|Read C:/p/prompt.md and follow it|-m|a/b|' });
    } finally { vi.unstubAllEnvs(); }
  });

  it('reads a headless session\'s Stop payload by transcript_path, a subagent\'s by its own', () => {
    expect(readStopPayload('{"transcript_path":"/t.jsonl"}')).toEqual({ transcript: '/t.jsonl' });
    expect(readStopPayload('{"transcript_path":"/main.jsonl","agent_transcript_path":"/a.jsonl"}')).toEqual({ transcript: '/a.jsonl' });
  });

  it('keeps a harness that writes more than a megabyte to stderr running', () => {
    expect(outsideSession(() => execRunner(['node', '-e', "process.stderr.write('x'.repeat(2e6))"], tmpdir())).code).toBe(0);
  });
});
