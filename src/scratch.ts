// Engine scratch under the cache: one folder per checkout (prompts, noted transcripts, part verdicts); throwaway checkouts under the temp dir.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const made = (dir: string): string => { mkdirSync(dir, { recursive: true }); return dir; };

const cache = (): string => join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'xp');

// One scratch folder's path per checkout: a readable name plus a path hash; a name only, nothing made.
export const scratchPath = (cwd: string): string => join(cache(), `${basename(cwd)}-${createHash('sha1').update(cwd).digest('hex').slice(0, 8)}`);

// The scratch folder, created on first use by a writer.
export const scratchDir = (cwd: string): string => made(scratchPath(cwd));

// What the sandbox mounts writable: the workspace, the private home, gate exports; the host writes there only through git or into a directory it made.
export const sandboxDir = (cwd: string): string => made(join(scratchDir(cwd), 'sandbox'));
export const exportsDir = (cwd: string): string => made(join(sandboxDir(cwd), 'exports'));
// A tree exported for a copy box: filled by the host where no box can write; only its own copy box mounts it.
export const copiesDir = (cwd: string): string => made(join(sandboxDir(cwd), 'copies'));
// Agent files outside the project: mounted writable at their own path; the host only reads them.
export const agentDir = (cwd: string): string => made(join(sandboxDir(cwd), 'agent'));
// The prompts and the pointers beside them: the host's, mounted read-only (no agent can plant a link the host would write through).
export const promptDir = (cwd: string): string => made(join(scratchDir(cwd), 'prompts'));

// A run's own copy, made by `start`: <cache>/runs/<run>/<project>, its record beside it, where no agent of it writes.
// Every file of the run itself lies under `xp-run/` in it: the input, which no step changes, the brief that points to it, its notes.
export const RUN_DIR = 'xp-run', RUN_IN = `${RUN_DIR}/in`, RUN_BRIEFS = `${RUN_DIR}/briefs`;
export const runsDir = (): string => realpathSync(made(join(cache(), 'runs')));
export const recordOf = (copy: string): string => join(dirname(copy), 'run.json');
export const isCopy = (cwd: string): boolean => existsSync(recordOf(cwd)) && dirname(dirname(cwd)) === runsDir();

// Each fenced agent's id, holding the task file it is bound to: the hook's, in no checkout's scratch.
export const fenceDir = (): string => made(join(cache(), 'fenced'));

// A label as a file name: a part's `<step>/<part>` holds a slash.
export const fileOf = (label: string): string => encodeURIComponent(label);
// A label's prompt file: named by the checkout it runs in, so a copied checkout's record follows no path back to the original.
export const promptPath = (cwd: string, label: string): string => join(promptDir(cwd), `prompt-${fileOf(label)}.txt`);

// The frozen compose stack, and the files it pins.
export const stackFile = (cwd: string): string => join(scratchDir(cwd), 'stack.json');
export const pinnedFile = (cwd: string): string => join(scratchDir(cwd), 'stack-pinned.json');
export const pinnedOf = (cwd: string): string[] => existsSync(pinnedFile(cwd)) ? JSON.parse(readFileSync(pinnedFile(cwd), 'utf-8')) as string[] : [];

// Each process's throwaway checkouts in one folder of the system temp dir, its pid in the name and made fresh (never one another user made first), kept for the process.
const THROWAWAY = 'xp-engine-throwaway-';
let mine: string | undefined;
// A pid this user can signal, or one alive under another user: the one meaning of alive for pid files, locks and lends.
export const alive = (pid: number): boolean => { if (!(pid > 0)) return false; try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
// A throwaway checkout that goes with its process: dead processes' folders removed first, for the sweep.
export function throwawayDir(prefix: string): string {
  for (const e of readdirSync(tmpdir()).filter(e => e.startsWith(THROWAWAY))) {
    const pid = parseInt(e.slice(THROWAWAY.length), 10);
    if (pid > 0 && !alive(pid)) try { rmSync(join(tmpdir(), e), { recursive: true, force: true }); } catch { /* another user's: theirs to remove */ }
  }
  if (!mine || !existsSync(mine)) mine = mkdtempSync(join(tmpdir(), `${THROWAWAY}${process.pid}-`));
  return mkdtempSync(join(mine, prefix));
}
