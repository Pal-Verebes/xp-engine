// The harnesses the engine runs agents on: each a record of its default models, its preamble and its command line; the gates never learn which ran.
import { spawnSync } from 'node:child_process';
import { noteSession, noteUsage, sessionOf } from './artifacts.js';
import { BIN, claudeCode } from './claude-code.js';
import { codex } from './codex.js';
import { opencode } from './opencode.js';
import { shell, shQuote } from './os.js';
import type { Play } from './step.js';
import type { Usage } from './usage.js';

export interface Harness {
  name: string;
  // The model of attempts 1–3 and 4–6 of a step that names none; absent passes none, so the harness's own default runs.
  models: { default?: string; escalation?: string };
  // Where and how to work, in the harness's tool names.
  preamble: (dir: string) => string;
  // One dispatch as a process, run in the project.
  command: (d: Dispatch) => string[];
  // The dispatch's usage read from what the process printed; absent, the harness notes usage another way (Claude Code: its Stop hook names the transcript).
  usage?: (stdout: string, model?: string) => Usage | undefined;
  // The session the process started, read from what it printed; the next attempt of the label continues it (Claude Code's Stop hook keeps the session itself).
  session?: (stdout: string) => string | undefined;
  // Its life in the sandbox: hosts the proxy opens, credential variables forwarded when set, the home it seeds, transcripts moved out at a land (to `keep`), the interactive command.
  sandbox: HarnessSandbox;
}

export interface HarnessSandbox {
  hosts: string[];
  env: string[];
  // The files of the box's own login, home-relative: kept across a fresh home; a refreshable login is never copied in from the human's (one refresh token, two holders).
  login: string[];
  // Its own session files in the project, as git ignore patterns: the box's `.git` is read-only, so the engine keeps them out of git for it (Claude Code would append them to `info/exclude` itself).
  ignore?: string[];
  home: (dir: string, checkout: string) => void;
  // The box's transcripts moved out to `keep` at a land, and once it stopped (`stopped`) those a live session still writes.
  clean: (dir: string, keep: string, stopped?: boolean) => void;
  session?: (p: Plugin) => string[];
}

// The caller's plugin: the directory Claude Code loads its agents from, and the command its Stop hook runs.
export interface Plugin { dir: string; stopGate: string }
export interface Dispatch { promptFile: string; cwd: string; agent: string; model?: string; plugin?: Plugin; session?: string }

const BUILT_IN: Harness[] = [claudeCode, codex, opencode];
let projects: Harness[] = [];

// The project's harnesses (own-harness.ts), set once per process.
export const setProjectHarnesses = (list: Harness[]): void => { projects = list; };

// The run's harnesses: the built-ins, each one the project replaces swapped for its file (the first is the default), then the project's new ones.
export const harnesses = (): Harness[] => [
  ...BUILT_IN.map(b => projects.find(p => p.name === b.name) ?? b),
  ...projects.filter(p => !BUILT_IN.some(b => b.name === p.name)),
];

// A unit's harness by name; absent is the first; unknown throws, which halts the hand-out with this message.
export function harnessOf(name?: string): Harness {
  const all = harnesses();
  const h = name === undefined ? all[0] : all.find(x => x.name === name);
  if (!h) throw new Error(`unknown harness "${name}": one of ${all.map(x => x.name).join(', ')} (a harness of your own is .xp-engine/harnesses/<name>.mjs, committed)`);
  return h;
}

// This process's environment for a project's command: no harness's credential variables, which only an agent's own process keeps.
export function withoutLogin(): NodeJS.ProcessEnv {
  const names = harnesses().flatMap(h => h.sandbox.env);
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !names.includes(k)));
}

// One dispatch's process: its exit code, stderr, and stdout once it ran.
export type Runner = (argv: string[], cwd: string) => { code: number; stderr: string; stdout?: string };

// Set inside a Claude Code session: Claude Code headless is refused there before any process starts; other harnesses run.
export const IN_SESSION = 'Claude Code headless inside a Claude Code session: drive it in the session with the run skill of the plugin; the headless verb is for a terminal or CI';

// Both streams captured, stdin closed; run by sh (npm installs a Windows CLI as a sh script); a CLI that cannot start is 127 with the reason.
export const execRunner: Runner = (argv, cwd) => {
  if (process.env.CLAUDECODE && argv[0] === BIN) return { code: 1, stderr: IN_SESSION };
  const r = spawnSync(shell(), ['-c', shQuote(argv)], { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf-8', maxBuffer: Infinity });
  return r.error ? { code: 127, stderr: r.error.message } : { code: r.status ?? 1, stderr: r.stderr, stdout: r.stdout };
};

// Every dispatch on its unit's harness; a retry continues the label's session; a failing process is the world's, not an attempt.
export const harnessPlay = ({ run = execRunner, plugin }: { run?: Runner; plugin?: Plugin } = {}): Play => (label, promptFile, cwd, how) => {
  const h = harnessOf(how.harness);
  const session = sessionOf(cwd, label);
  const started = Date.now();
  const r = run(h.command({ promptFile, cwd, agent: how.agent, model: how.model, plugin, session }), cwd);
  // The usage a process printed is noted though it failed: its tokens were spent.
  const usage = h.usage?.(r.stdout ?? '', how.model);
  if (usage) noteUsage(cwd, label, { ...usage, durationMs: Date.now() - started });
  // The reason is stderr, else stdout's last lines (a CLI that prints its error there).
  if (r.code !== 0) throw new Error(`${label}: ${h.name} exited ${r.code}: ${r.stderr.trim() || (r.stdout ?? '').trim().split('\n').slice(-5).join(' / ')}`);
  // No usage parser: stdout is the agent's words, shown.
  if (!h.usage && r.stdout) process.stderr.write(r.stdout);
  const id = h.session?.(r.stdout ?? '');
  if (id) noteSession(cwd, label, id);
};
