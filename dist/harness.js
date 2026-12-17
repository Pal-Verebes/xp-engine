// The harnesses the engine runs agents on: each a record of its default models, its preamble and its command line; the gates never learn which ran.
import { spawnSync } from 'node:child_process';
import { noteSession, noteUsage, sessionOf } from './artifacts.js';
import { BIN, claudeCode } from './claude-code.js';
import { codex } from './codex.js';
import { opencode } from './opencode.js';
import { shell, shQuote } from './os.js';
const BUILT_IN = [claudeCode, codex, opencode];
let projects = [];
// The project's harnesses (own-harness.ts), set once per process.
export const setProjectHarnesses = (list) => { projects = list; };
// The run's harnesses: the built-ins, each one the project replaces swapped for its file (the first is the default), then the project's new ones.
export const harnesses = () => [
    ...BUILT_IN.map(b => projects.find(p => p.name === b.name) ?? b),
    ...projects.filter(p => !BUILT_IN.some(b => b.name === p.name)),
];
// A unit's harness by name; absent is the first; unknown throws, which halts the hand-out with this message.
export function harnessOf(name) {
    const all = harnesses();
    const h = name === undefined ? all[0] : all.find(x => x.name === name);
    if (!h)
        throw new Error(`unknown harness "${name}": one of ${all.map(x => x.name).join(', ')} (a harness of your own is .xp-engine/harnesses/<name>.mjs, committed)`);
    return h;
}
// This process's environment for a project's command: no harness's credential variables, which only an agent's own process keeps.
export function withoutLogin() {
    const names = harnesses().flatMap(h => h.sandbox.env);
    return Object.fromEntries(Object.entries(process.env).filter(([k]) => !names.includes(k)));
}
// Set inside a Claude Code session: Claude Code headless is refused there before any process starts; other harnesses run.
export const IN_SESSION = 'Claude Code headless inside a Claude Code session: drive it in the session with the run skill of the plugin; the headless verb is for a terminal or CI';
// Both streams captured, stdin closed; run by sh (npm installs a Windows CLI as a sh script); a CLI that cannot start is 127 with the reason.
export const execRunner = (argv, cwd) => {
    if (process.env.CLAUDECODE && argv[0] === BIN)
        return { code: 1, stderr: IN_SESSION };
    const r = spawnSync(shell(), ['-c', shQuote(argv)], { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf-8', maxBuffer: Infinity });
    return r.error ? { code: 127, stderr: r.error.message } : { code: r.status ?? 1, stderr: r.stderr, stdout: r.stdout };
};
// Every dispatch on its unit's harness; a retry continues the label's session; a failing process is the world's, not an attempt.
export const harnessPlay = ({ run = execRunner, plugin } = {}) => (label, promptFile, cwd, how) => {
    const h = harnessOf(how.harness);
    const session = sessionOf(cwd, label);
    const started = Date.now();
    const r = run(h.command({ promptFile, cwd, agent: how.agent, model: how.model, plugin, session }), cwd);
    // The usage a process printed is noted though it failed: its tokens were spent.
    const usage = h.usage?.(r.stdout ?? '', how.model);
    if (usage)
        noteUsage(cwd, label, { ...usage, durationMs: Date.now() - started });
    // The reason is stderr, else stdout's last lines (a CLI that prints its error there).
    if (r.code !== 0)
        throw new Error(`${label}: ${h.name} exited ${r.code}: ${r.stderr.trim() || (r.stdout ?? '').trim().split('\n').slice(-5).join(' / ')}`);
    // No usage parser: stdout is the agent's words, shown.
    if (!h.usage && r.stdout)
        process.stderr.write(r.stdout);
    const id = h.session?.(r.stdout ?? '');
    if (id)
        noteSession(cwd, label, id);
};
