// the workflow CLI's `step --bg`: the step in a detached process, its output in the scratch dir; a call answers for the run in flight or unread, else starts one.
import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pendingHandout } from './artifacts.js';
import { RELAY_WAIT_MS } from './claude-code.js';
import { git } from './commit.js';
import { endCommands } from './sandbox.js';
import { alive, scratchDir } from './scratch.js';
import { syncing } from './workspace.js';

// The pid a run's file holds; 0 when there is none.
export const pidOf = (file: string): number => existsSync(file) ? Number(readFileSync(file, 'utf-8')) : 0;

type Files = { out: string; err: string; pid: string };

// Detached: it outlives this call and the shell that made it; no console window of its own on Windows.
function launch(cwd: string, command: string[], files: Files): void {
  const fd = openSync(files.out, 'w');
  const errFd = files.err === files.out ? fd : openSync(files.err, 'w');
  const child = spawn(command[0], command.slice(1), { cwd, detached: true, windowsHide: true, stdio: ['ignore', fd, errFd] });
  closeSync(fd);
  if (errFd !== fd) closeSync(errFd);
  writeFileSync(files.pid, String(child.pid));
  child.unref();
}

// A part's run: stdout and stderr in the one file.
export const spawnDetached = (cwd: string, command: string[], out: string, pidFile: string): void => launch(cwd, command, { out, err: out, pid: pidFile });

// A detached step (`bg`), a gate (`part-<label>`) or an engine process's step (`step-<pid>`) is alive: it writes the checkout and the workspace, nothing else may sync over it.
export const running = (cwd: string): boolean => {
  const dir = scratchDir(cwd);
  return readdirSync(dir).some(f => /^(bg|part-.+|step-\d+)\.pid$/.test(f) && alive(pidOf(join(dir, f))));
};

// A step this process runs, marked for `running` while it runs.
export async function stepping<T>(cwd: string, fn: () => Promise<T>): Promise<T> {
  const file = join(scratchDir(cwd), `step-${process.pid}.pid`);
  writeFileSync(file, String(process.pid));
  try { return await fn(); } finally { rmSync(file, { force: true }); }
}

const pause = (): Promise<void> => new Promise(r => setTimeout(r, 100));

// When a process began, as Linux tells it, undefined elsewhere: a pid alone may be another process's by now.
const bornOf = (pid: number): string | undefined => {
  try { const stat = readFileSync(`/proc/${pid}/stat`, 'utf-8'); return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]; } catch { return undefined; }
};

// A process's own mark while its gate runs: when it began, and the commit and hand-out it judges, none in a project without a commit (a folder's `check` asks for none).
interface Mark { born?: string; on?: string }
const markFile = (cwd: string, pid: number): string => join(scratchDir(cwd), `judging-${pid}`);
const markOf = (cwd: string, pid: number): Mark | undefined => { try { return JSON.parse(readFileSync(markFile(cwd, pid), 'utf-8')) as Mark; } catch { return undefined; } };
const judgedOn = (cwd: string): string => JSON.stringify([git(cwd, ['rev-parse', 'HEAD']), pendingHandout(cwd)]);

export async function judging<T>(cwd: string, gate: () => T | Promise<T>): Promise<T> {
  const file = markFile(cwd, process.pid);
  let on: string | undefined;
  try { on = judgedOn(cwd); } catch { /* no commit */ }
  writeFileSync(file, JSON.stringify({ born: bornOf(process.pid), on }));
  try { return await gate(); } finally { rmSync(file, { force: true }); }
}

// The run's gate judges a commit or a hand-out the checkout has no more; its mark read again after, as a gate that ends lets its step commit.
const judgesGone = (cwd: string, pid: number): boolean => {
  const on = markOf(cwd, pid)?.on;
  return on !== undefined && on !== judgedOn(cwd) && markOf(cwd, pid)?.on === on;
};

// A detached run in its gate ended, with all it started here and in the box, never inside a sync; a process that is not the one that left the mark is let be.
export async function endRun(cwd: string, pid: number): Promise<void> {
  const born = markOf(cwd, pid)?.born;
  const same = (): boolean => born !== undefined && bornOf(pid) === born;
  if (!same()) return;
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    while (syncing(cwd)) await pause();
    if (same()) try { process.kill(-pid, signal); } catch { /* ended meanwhile */ }
    for (const end = Date.now() + 5000; same() && Date.now() < end;) await pause();
  }
  endCommands(cwd, pid);
  rmSync(markFile(cwd, pid), { force: true });
}

// The run's output once it ended (then cleared), else PENDING after waitMs; a dead silent run restarts, and so does one that judges a tree that is gone; one run per name (`bg`, or `play-<label>`).
export async function background(cwd: string, command: string[], waitMs = RELAY_WAIT_MS, name = 'bg'): Promise<string> {
  const dir = scratchDir(cwd);
  const out = join(dir, `${name}.out`);
  const pidFile = join(dir, `${name}.pid`);
  const err = join(dir, `${name}.err`);
  const read = (f: string): string => (existsSync(f) ? readFileSync(f, 'utf-8') : '');
  // The answer is stderr then stdout, so the last line is the step's own and a failure keeps its cause.
  const said = (): string => read(err) + read(out);
  if (judgesGone(cwd, pidOf(pidFile))) {
    await endRun(cwd, pidOf(pidFile));
    if (!alive(pidOf(pidFile))) for (const f of [out, err]) rmSync(f, { force: true });
  }
  // A run killed before it said anything (its pid dead, its output empty) is no answer: started afresh.
  if (existsSync(pidFile) && !alive(pidOf(pidFile)) && !said()) rmSync(pidFile);
  if (!existsSync(pidFile)) launch(cwd, command, { out, err, pid: pidFile });
  const pid = pidOf(pidFile);
  for (const end = Date.now() + waitMs; alive(pid) && Date.now() < end;) await pause();
  if (alive(pid)) return 'PENDING\n';
  const text = said();
  rmSync(pidFile, { force: true });
  rmSync(out, { force: true });
  rmSync(err, { force: true });
  return text;
}
