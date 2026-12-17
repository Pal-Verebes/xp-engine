// Claude Code as a harness: everything the engine knows of it lives here (the record, the Stop payload, the transcript's dispatch line and tokens).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { Harness, HarnessSandbox, Plugin } from './harness.js';
import { copyIn, dirsIn, entriesIn, moveOrDrop } from './home.js';
import type { Usage } from './usage.js';

export interface StopPayload { transcript?: string }

// The Stop hook's stdin in the engine's words: a subagent's Stop names its own transcript, a headless session's Stop the session's; unreadable is nothing.
export function readStopPayload(input: string): StopPayload | undefined {
  try {
    const p = JSON.parse(input) as { agent_transcript_path?: string; transcript_path?: string };
    return { transcript: p.agent_transcript_path ?? p.transcript_path };
  } catch { return undefined; }
}

// The caller's plugin, loaded for its agents, its stop gate as the session's Stop hook.
const pluginArgs = (p: Plugin): string[] =>
  ['--plugin-dir', p.dir, '--settings', JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: p.stopGate }] }] } })];

// The dispatch sentence the driver sends and the Stop hook finds in the transcript.
const dispatchLine = (promptFile: string): string => `Read ${promptFile} with the Read tool and follow it exactly as your task.`;

// Where and how to work, in the harness's tool names.
const preamble = (dir: string): string => `=== TASK ===
Your project working directory is ${dir}. Every Read and Edit uses an absolute path under it; every Bash command begins with \`cd ${dir} && \`.
Change files only with the Edit tool (\`old_string: ''\` creates a file). Where Read refuses a file as binary, change it in place with Bash, touching only the lines you change. Do not run git: the engine commits after its gate verifies you.
Run a long command in the foreground with \`timeout: ${COMMAND_BOUND_MS}\`; never put a command in the background and poll it (no \`pgrep\` or \`sleep\` loop).
============

`;

// The human's own files a session reads (settings, rules), copied when present; never the login (the box keeps its own).
const HOME_FILES = ['settings.json', 'CLAUDE.md', 'rules'];

// The account record without the human's projects: onboarding done, the checkout trusted, bypass mode accepted, so the session opens at its prompt.
function account(checkout: string): object {
  const file = join(homedir(), '.claude.json');
  const own = existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) as { oauthAccount?: unknown } : {};
  return { hasCompletedOnboarding: true, bypassPermissionsModeAccepted: true, oauthAccount: own.oauthAccount, projects: { [checkout]: { hasTrustDialogAccepted: true } } };
}

// Claude Code in the sandbox; at each land, file history and todos are cleared so a later step cannot read a landed one's work, and shell snapshots are kept because they carry the plugin bin on PATH.
const sandbox: HarnessSandbox = {
  hosts: ['api.anthropic.com', 'console.anthropic.com', 'platform.claude.com', 'claude.ai', 'statsig.anthropic.com'],
  env: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'],
  login: ['.claude/.credentials.json'],
  ignore: ['**/.claude/scheduled_tasks.lock'],
  home: (dir, checkout) => {
    mkdirSync(join(dir, '.claude'), { recursive: true });
    copyIn(dir, HOME_FILES.map(f => join('.claude', f)));
    writeFileSync(join(dir, '.claude.json'), JSON.stringify(account(checkout)));
  },
  clean: (dir, keep, stopped) => {
    const claude = join(dir, '.claude');
    for (const d of ['file-history', 'todos']) rmSync(join(claude, d), { recursive: true, force: true });
    for (const p of dirsIn(join(claude, 'projects'))) {
      for (const s of dirsIn(p)) moveOrDrop(join(s, 'subagents'), join(keep, basename(p), basename(s)));
      if (stopped) for (const f of entriesIn(p).filter(f => f.endsWith('.jsonl'))) moveOrDrop(join(p, f), join(keep, basename(p), f));
    }
  },
  session: p => [BIN, '--plugin-dir', p.dir, '--dangerously-skip-permissions', '--model', MODELS.default],
};

// The CLI, as the session guard knows it.
export const BIN = 'claude';
// Sonnet, then opus: the box session starts on the default too, so a fresh home keeps no model of its own.
const MODELS = { default: 'sonnet', escalation: 'opus' };

// Sonnet, then opus; headless, the dispatched agent from the caller's plugin, its stop gate as the session's Stop hook; usage from the transcript the hook names.
export const claudeCode: Harness = {
  name: 'claude',
  models: MODELS,
  preamble,
  command: d => [BIN, '-p', dispatchLine(d.promptFile), '--agent', d.agent,
    ...(d.model ? ['--model', d.model] : []), ...(d.plugin ? pluginArgs(d.plugin) : []), '--permission-mode', 'bypassPermissions'],
  sandbox,
};

// An agent file: a one-line tools list (none inherits every tool), never Write; its Stop gate is its plugin's SubagentStop hook, not the file's.
export function agentFileProblem(text: string): string | null {
  const line = /^tools:[ \t]*(\S.*)$/m.exec(text)?.[1];
  if (!line) return 'no one-line "tools:" list: name its tools, never Write';
  return line.split(',').map(t => t.trim()).includes('Write') ? 'has Write' : null;
}

// The relayed, Stop-hook and `--bg` wait: under Claude's 5-minute prompt cache.
export const RELAY_WAIT_MS = 180_000;
// An agent's own long command (a suite, a build): the Bash tool's longest bound, its work and not a wait.
export const COMMAND_BOUND_MS = 600_000;
// What the hook answers while the gate outlives its wait: the agent's turn is progress for the runtime, its next stop waits on the same run.
export const STILL_RUNNING = 'the gate is still running: change nothing and stop again';

interface CallUsage {
  input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_1h_input_tokens?: number };
  cache_read_input_tokens?: number;
  output_tokens?: number;
}

interface Entry { timestamp?: unknown; type?: string; message?: { id?: unknown; model?: unknown; usage?: CallUsage; content?: unknown } }

// A transcript line, or nothing for a torn one (the file may still be flushing).
function parse(line: string): Entry | undefined {
  try { return JSON.parse(line) as Entry; } catch { return undefined; }
}

// The driver's dispatch sentence (dispatchLine); the prompt file is the dispatch's identity.
const DISPATCH = /Read (.+?) with the Read tool and follow it exactly as your task\./;

// A message's text: a string, or its text parts joined.
const textOf = (content: unknown): string => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map(c => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).join('\n') : '';

// The prompt file a step agent was dispatched with, from its transcript's text: the first user message naming one; none for any other agent.
export function promptFileOf(text: string): string | undefined {
  for (const line of text.split('\n')) {
    const entry = parse(line);
    const m = entry?.type === 'user' ? DISPATCH.exec(textOf(entry.message?.content)) : null;
    if (m) return m[1];
  }
  return undefined;
}

// An API call's message id; a line without usage, a model or an id is not a call.
const callOf = (entry: Entry): string | undefined => {
  const m = entry.message;
  return entry.type === 'assistant' && m?.usage && typeof m.model === 'string' && typeof m.id === 'string' ? m.id : undefined;
};

// One pass over the transcript; a streamed API call spans several lines, so the last line per message id wins; the duration starts after the last `counted` call.
function callsOf(text: string, counted: string[]): { calls: Map<string, { model: string; usage: CallUsage }>; durationMs: number } {
  const calls = new Map<string, { model: string; usage: CallUsage }>();
  const skip = new Set(counted);
  let first = '';
  let last = '';
  for (const line of text.split('\n')) {
    const entry = line.trim() ? parse(line) : undefined;
    if (!entry || typeof entry.timestamp !== 'string') continue;
    const call = callOf(entry);
    if (call && skip.has(call)) { first = ''; continue; }
    first ||= entry.timestamp;
    last = entry.timestamp;
    if (call) calls.set(call, { model: entry.message?.model as string, usage: entry.message?.usage as CallUsage });
  }
  return { calls, durationMs: Date.parse(last) - Date.parse(first) };
}

// Tokens by kind summed over the calls, every model id seen joined with `+` in order of appearance; none is no usage.
function sumOf(calls: { model: string; usage: CallUsage }[], durationMs: number): Usage | undefined {
  if (!calls.length) return undefined;
  const u: Usage = { model: [...new Set(calls.map(c => c.model))].join('+'), input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, durationMs };
  for (const { usage } of calls) {
    const write1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    u.input += usage.input_tokens ?? 0;
    u.cacheWrite1h += write1h;
    u.cacheWrite5m += (usage.cache_creation_input_tokens ?? 0) - write1h;
    u.cacheRead += usage.cache_read_input_tokens ?? 0;
    u.output += usage.output_tokens ?? 0;
  }
  return u;
}

// A transcript's tokens by kind over its calls not yet `counted`.
export function transcriptUsage(text: string, counted: string[] = []): Usage | undefined {
  const { calls, durationMs } = callsOf(text, counted);
  return sumOf([...calls.values()], durationMs);
}

// Every call id in a transcript, counted or not.
export const callIds = (text: string): string[] => [...callsOf(text, []).calls.keys()];

// The noted transcript's usage, `counted` calls left out; none read is a warning and no row, never an estimate.
export function usageAt(path: string, text: string | undefined, counted: string[] = []): Usage | undefined {
  const fresh = text === undefined ? undefined : transcriptUsage(text, counted);
  if (!fresh && (text === undefined || !callIds(text).length)) process.stderr.write(`warning: ${text === undefined ? 'cannot read' : 'no API call in'} ${path}; no usage recorded\n`);
  return fresh;
}
