// Codex as a harness: its own default model, `codex exec` in a workspace-write sandbox, its usage from the JSONL it prints.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Harness, HarnessSandbox } from './harness.js';
import { copyIn, moveOrDrop } from './home.js';
import type { Usage } from './usage.js';

interface TurnUsage { input_tokens?: number; cached_input_tokens?: number; cache_write_input_tokens?: number; output_tokens?: number }

// The last `turn.completed` carries the thread's total: cached input is a part of input.
function usage(stdout: string, model?: string): Usage | undefined {
  let last: TurnUsage | undefined;
  for (const line of stdout.split('\n')) {
    try {
      const e = JSON.parse(line) as { type?: string; usage?: TurnUsage };
      if (e.type === 'turn.completed' && e.usage) last = e.usage;
    } catch { /* not an event line */ }
  }
  if (!last) return undefined;
  const cached = last.cached_input_tokens ?? 0;
  return { model: model ?? 'codex default', input: (last.input_tokens ?? 0) - cached, cacheWrite5m: last.cache_write_input_tokens ?? 0, cacheWrite1h: 0, cacheRead: cached, output: last.output_tokens ?? 0, durationMs: 0 };
}

// The thread id from `thread.started`; `codex exec resume <id> <prompt>` continues it, with the directory and sandbox policy the thread started with.
const session = (stdout: string): string | undefined => {
  for (const line of stdout.split('\n')) {
    try {
      const e = JSON.parse(line) as { type?: string; thread_id?: string };
      if (e.type === 'thread.started' && e.thread_id) return e.thread_id;
    } catch { /* not an event line */ }
  }
  return undefined;
};

// Codex in the sandbox: its API and login hosts, its key variables, its own login kept, the human's config.toml copied in, its session files moved out to `keep` and its prompt history cleared at each land.
const sandbox: HarnessSandbox = {
  hosts: ['api.openai.com', 'auth.openai.com', 'chatgpt.com'],
  env: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  login: ['.codex/auth.json'],
  home: dir => copyIn(dir, ['.codex/config.toml']),
  clean: (dir, keep) => {
    const codex = join(dir, '.codex');
    moveOrDrop(join(codex, 'sessions'), join(keep, 'codex'));
    rmSync(join(codex, 'history.jsonl'), { force: true });
  },
};

const task = (promptFile: string): string => `Read ${promptFile} and follow it exactly as your task.`;
// A resumed session read the prompt before: told to read it again.
const again = (promptFile: string): string => `Read ${promptFile} again: it may have changed since you last read it. Follow it exactly as your task.`;

export const codex: Harness = {
  name: 'codex',
  models: {},
  preamble: dir => `=== TASK ===
Your project working directory is ${dir}. Change files only under it.
Do not run git: the engine commits after its gate verifies you.
============

`,
  command: d => d.session
    ? ['codex', 'exec', 'resume', d.session, again(d.promptFile), ...(d.model ? ['-m', d.model] : []), '--json']
    : ['codex', 'exec', task(d.promptFile), '-C', d.cwd, ...(d.model ? ['-m', d.model] : []), '--sandbox', 'workspace-write', '--json'],
  usage,
  session,
  sandbox,
};
