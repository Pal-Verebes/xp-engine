// A harness of the project's own: `.xp-engine/harnesses/<name>.mjs`, loaded from HEAD's blob, never the working file an agent could edit.
import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import { gitList } from './commit.js';
import { setProjectHarnesses, type Harness } from './harness.js';

export const PROJECT_DIR = '.xp-engine';
const HARNESS_DIR = `${PROJECT_DIR}/harnesses/`;
const NOT_A_HARNESS = 'its default export is not a harness: it needs models, preamble, command and sandbox (see the engine\'s CONTRACT.md)';

let memo: { cwd: string; done: Promise<void> } | undefined;

const git = (cwd: string, args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: Infinity });

// HEAD's `*.mjs` blobs under .xp-engine/harnesses/: [path, blob id]; none without HEAD, the folder or a repository.
function blobs(cwd: string): [string, string][] {
  let out: string[];
  try { out = gitList(cwd, ['ls-tree', '--full-tree', 'HEAD', '--', HARNESS_DIR]); } catch { return []; }
  return out.map(l => l.match(/^\d+ blob (\w+)\t(.+\.mjs)$/s)).filter(m => m !== null).map(m => [m[2], m[1]]);
}

const fns = (o: Record<string, unknown>, keys: string[]): boolean => keys.every(k => typeof o[k] === 'function');
const arrays = (o: Record<string, unknown>, keys: string[]): boolean => keys.every(k => Array.isArray(o[k]));

// The shape the engine reads; a name field is the file's.
function isHarness(x: unknown): x is Harness {
  const h = x as Record<string, unknown> | undefined;
  const box = h?.sandbox as Record<string, unknown> | undefined;
  return !!h && typeof h.models === 'object' && h.models !== null && fns(h, ['preamble', 'command']) && !!box && arrays(box, ['hosts', 'env', 'login']) && fns(box, ['home', 'clean']);
}

// One file: imported from its committed text as a data: URL (nothing written), its errors prefixed with its path.
async function loadOne(path: string, text: string): Promise<Harness> {
  let exported: unknown;
  try {
    exported = ((await import(`data:text/javascript,${encodeURIComponent(text)}`)) as { default?: unknown }).default;
  } catch (e) { throw new Error(`${path}: ${(e as Error).message}`); }
  if (!isHarness(exported)) throw new Error(`${path}: ${NOT_A_HARNESS}`);
  return named(path, exported);
}

// A function of the file whose errors name the file.
const blamed = <F extends (...a: never[]) => unknown>(path: string, fn: F): F => ((...a: Parameters<F>) => {
  try { return fn(...a); } catch (e) { throw new Error(`${path}: ${(e as Error).message}`); }
}) as F;
const maybe = <F extends (...a: never[]) => unknown>(path: string, fn: F | undefined): F | undefined => fn && blamed(path, fn);

// The export as the engine runs it: the file's name, every function's error naming the file.
function named(path: string, h: Harness): Harness {
  const box = h.sandbox;
  return {
    ...h, name: basename(path, '.mjs'), preamble: blamed(path, h.preamble), command: blamed(path, h.command), usage: maybe(path, h.usage), session: maybe(path, h.session),
    sandbox: { ...box, home: blamed(path, box.home), clean: blamed(path, box.clean), session: maybe(path, box.session) },
  };
}

// The .xp-engine/ files the engine reads: the sandbox's three and the harnesses.
const READ = /^\.xp-engine\/(sandbox\/(Containerfile|hosts|mounts)|harnesses\/[^/]+\.mjs)$/;

// The listed paths' changes not committed (the human's draft or edit; one the project ignores only where the engine reads it under .xp-engine/), or none.
export const uncommitted = (cwd: string, paths: string[]): string[] => {
  try { return gitList(cwd, ['status', '--porcelain', '--no-renames', '-uall', '--ignored', '--', ...paths]).filter(l => (!l.startsWith('!! ') || READ.test(l.slice(3)))).map(l => l.slice(3)).sort(); } catch { return []; }
};

// HEAD's harness files as [path, text], read on the host: what the box's clean is handed.
export const harnessTexts = (cwd: string): [string, string][] => blobs(cwd).map(([path, blob]) => [path, git(cwd, ['cat-file', '-p', blob])]);

// The project's harnesses from their texts; a file that fails stops the load with its reason.
export const loadTexts = (texts: [string, string][]): Promise<void> => Promise.all(texts.map(([path, text]) => loadOne(path, text))).then(setProjectHarnesses);

// The project's harnesses, once per process and checkout; a file that fails stops the load with its reason.
export function loadHarnesses(cwd: string): Promise<void> {
  if (memo?.cwd === cwd) return memo.done;
  const done = loadTexts(harnessTexts(cwd));
  memo = { cwd, done };
  return done;
}

// Tests only: forget what was loaded.
export const resetHarnesses = (): void => { memo = undefined; setProjectHarnesses([]); };
