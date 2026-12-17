// opencode as a harness of your own: a copy of the engine's built-in, written as a project file.
// Put it at .xp-engine/harnesses/<name>.mjs and commit it; its file name is its harness name ("myopencode").
// Self-contained: the engine imports it from its committed text, so no imports of files beside it.
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const DATA = '.local/share/opencode';

// Every `step_finish` event is one model call; its tokens summed.
function usage(stdout, model) {
  const u = { model: model ?? 'opencode default', input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, durationMs: 0 };
  let calls = 0;
  for (const line of stdout.split('\n')) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const t = e.type === 'step_finish' ? e.part?.tokens : undefined;
    if (!t) continue;
    calls++;
    u.input += t.input ?? 0; u.output += (t.output ?? 0) + (t.reasoning ?? 0); u.cacheWrite5m += t.cache?.write ?? 0; u.cacheRead += t.cache?.read ?? 0;
  }
  return calls ? u : undefined;
}

// The session id every event carries; the next attempt continues it.
function session(stdout) {
  for (const line of stdout.split('\n')) {
    try { const e = JSON.parse(line); if (e.sessionID) return e.sessionID; } catch { /* not an event line */ }
  }
  return undefined;
}

export default {
  models: {},
  preamble: dir => `=== TASK ===
Your project working directory is ${dir}. Change files only under it.
Do not run git: the engine commits after its gate verifies you.
============

`,
  command: d => ['opencode', 'run', d.session ? `Read ${d.promptFile} again: it may have changed since you last read it. Follow it exactly as your task.` : `Read ${d.promptFile} and follow it exactly as your task.`, '--dir', d.cwd, ...(d.agent.includes(':') ? [] : ['--agent', d.agent]), ...(d.model ? ['-m', d.model] : []), '--auto', '--format', 'json', ...(d.session ? ['--session', d.session] : [])],
  usage,
  session,
  sandbox: {
    hosts: ['opencode.ai', 'models.dev'],
    env: [],
    login: [`${DATA}/auth.json`],
    // Your opencode settings copied into the box's private home.
    home: dir => {
      for (const f of ['.config/opencode/opencode.json', '.config/opencode/opencode.jsonc']) {
        if (!existsSync(join(homedir(), f))) continue;
        mkdirSync(dirname(join(dir, f)), { recursive: true });
        cpSync(join(homedir(), f), join(dir, f));
      }
    },
    // At each land: everything in opencode's data folder but the login moved out to `keep`.
    clean: (dir, keep) => {
      // Never through a link the box planted: it could point at your own files.
      let at = dir;
      for (const part of DATA.split('/')) {
        at = join(at, part);
        if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) { rmSync(at, { force: true }); return; }
      }
      const data = join(dir, DATA);
      if (!existsSync(data)) return;
      for (const f of readdirSync(data).filter(f => f !== 'auth.json')) {
        try { mkdirSync(join(keep, 'opencode'), { recursive: true }); renameSync(join(data, f), join(keep, 'opencode', f)); } catch { rmSync(join(data, f), { recursive: true, force: true }); }
      }
    },
  },
};
