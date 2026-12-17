// opencode as a harness: its own default model, `opencode run` approving its own tool calls, its usage from the JSON events it prints.
import { join } from 'node:path';
import type { Harness, HarnessSandbox } from './harness.js';
import { copyIn, entriesIn, moveOrDrop } from './home.js';
import type { Usage } from './usage.js';

interface StepTokens { input?: number; output?: number; reasoning?: number; cache?: { write?: number; read?: number } }

// Every `step_finish` is one model call; cache writes are the API's default five-minute ones; reasoning tokens are output, billed as such.
function usage(stdout: string, model?: string): Usage | undefined {
  const u: Usage = { model: model ?? 'opencode default', input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, durationMs: 0 };
  let calls = 0;
  for (const line of stdout.split('\n')) {
    try {
      const e = JSON.parse(line) as { type?: string; part?: { tokens?: StepTokens } };
      const t = e.type === 'step_finish' ? e.part?.tokens : undefined;
      if (!t) continue;
      calls++;
      u.input += t.input ?? 0; u.output += (t.output ?? 0) + (t.reasoning ?? 0); u.cacheWrite5m += t.cache?.write ?? 0; u.cacheRead += t.cache?.read ?? 0;
    } catch { /* not an event line */ }
  }
  return calls ? u : undefined;
}

// The session id every event carries; `--session <id>` continues it.
const session = (stdout: string): string | undefined => {
  for (const line of stdout.split('\n')) {
    try {
      const e = JSON.parse(line) as { sessionID?: string };
      if (e.sessionID) return e.sessionID;
    } catch { /* not an event line */ }
  }
  return undefined;
};

// opencode's data folder: its login beside its sessions (database, snapshots, logs).
const DATA = '.local/share/opencode';
const LOGIN = `${DATA}/auth.json`;

// opencode in the sandbox: its own endpoint and model list, its own login kept, the human's config copied in, everything else in its data folder moved out to `keep` at each land. A provider's key or host is the workflow's sandbox `hosts` and the box's own login.
const sandbox: HarnessSandbox = {
  hosts: ['opencode.ai', 'models.dev'],
  env: [],
  login: [LOGIN],
  home: dir => copyIn(dir, ['.config/opencode/opencode.json', '.config/opencode/opencode.jsonc']),
  clean: (dir, keep) => {
    const data = join(dir, DATA);
    for (const f of entriesIn(data).filter(f => f !== 'auth.json')) moveOrDrop(join(data, f), join(keep, 'opencode', f));
  },
};

export const opencode: Harness = {
  name: 'opencode',
  models: {},
  preamble: dir => `=== TASK ===
Your project working directory is ${dir}. Change files only under it.
Do not run git: the engine commits after its gate verifies you.
============

`,
  // A bare agent name is opencode's own (`.opencode/agents/<name>.md`); a plugin's, with its colon, is Claude Code's and is not passed.
  command: d => ['opencode', 'run', d.session ? `Read ${d.promptFile} again: it may have changed since you last read it. Follow it exactly as your task.` : `Read ${d.promptFile} and follow it exactly as your task.`, '--dir', d.cwd, ...(d.agent.includes(':') ? [] : ['--agent', d.agent]), ...(d.model ? ['-m', d.model] : []), '--auto', '--format', 'json', ...(d.session ? ['--session', d.session] : [])],
  usage,
  session,
  sandbox,
};
