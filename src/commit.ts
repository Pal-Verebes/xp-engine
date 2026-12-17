// The engine's commit: the whole tree under one subject, empty allowed, no project hooks run.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { WORK_DIR, type Workflow } from './workflow.js';

// Git's options that take the next argument as their value.
const VALUED = ['-c', '--git-dir', '--work-tree'];
// The subcommand: the first argument past git's own options, for an error's name.
function subcommand(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i += VALUED.includes(args[i]) ? 2 : 1) if (!args[i].startsWith('-')) return args[i];
  return args[0];
}

// Git in the checkout, its stdout as git wrote it (`env`: another index); a failure carries git's own stderr.
function run(cwd: string, args: string[], input?: string, env: NodeJS.ProcessEnv = process.env): string {
  try {
    // 64 MB: the hand-out carries the whole gate history.
    return execFileSync('git', args, { cwd, input, env, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new Error(`git ${subcommand(args)}: ${err.stderr?.trim() || err.message}`);
  }
}

// Git in the checkout, its stdout trimmed: one value, never a list of names (`env`: another index).
export const git = (cwd: string, args: string[], input?: string, env?: NodeJS.ProcessEnv): string => run(cwd, args, input, env).trim();

// Never into a submodule, whatever the human's config: git run inside one reads its config, an agent's in the workspace.
export const NO_RECURSE = ['-c', 'submodule.recurse=false'];

// Every list of names git prints, with -z (before any `--`): each name whole, whatever its bytes, never quoted, trimmed or cut at a newline (`env`: another index).
export function gitList(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string[] {
  const at = args.includes('--') ? args.indexOf('--') : args.length;
  return run(cwd, [...NO_RECURSE, ...args.slice(0, at), '-z', ...args.slice(at)], undefined, env).split('\0').filter(Boolean);
}

// The path of a `ls-files -s` or `ls-tree` entry: all after its first tab.
export const pathOf = (entry: string): string => entry.slice(entry.indexOf('\t') + 1);
// The submodule paths among such entries (mode 160000).
export const linksOf = (entries: string[]): string[] => entries.filter(e => e.startsWith('160000 ')).map(pathOf);

// Unstage nested repositories HEAD does not track (a killed run's leftovers would commit as dangling submodules); after a `git add -A` on the index `env` names.
export function unstageNewGitlinks(cwd: string, env: NodeJS.ProcessEnv = process.env): void {
  let held: string[] = [];
  try { held = linksOf(gitList(cwd, ['ls-tree', '-r', 'HEAD'], env)); } catch { /* no HEAD yet: every nested repository is new */ }
  const fresh = linksOf(gitList(cwd, ['ls-files', '-s'], env)).filter(p => !held.includes(p));
  if (fresh.length) execFileSync('git', ['--literal-pathspecs', 'rm', '--cached', '-q', '-f', '--', ...fresh], { cwd, env, stdio: 'ignore' });
}

// Each owned folder's files whatever the project ignores, by the folder's own ignores alone (listed on an index that does not exist, the folder as the work tree); a linked folder and nested repositories skipped.
function ownedFiles(cwd: string, dirs: string[], env: NodeJS.ProcessEnv = process.env): string[] {
  const gitDir = git(cwd, ['rev-parse', '--absolute-git-dir']);
  const none = { ...env, GIT_INDEX_FILE: join(gitDir, 'xp-engine-no-index') };
  const real = dirs.filter(d => lstatSync(join(cwd, d), { throwIfNoEntry: false })?.isDirectory());
  return real.flatMap(d => gitList(join(cwd, d), ['--git-dir', gitDir, '--work-tree', '.', 'ls-files', '-o', '--exclude-standard'], none).filter(f => !f.endsWith('/')).map(f => posix.join(d, f)));
}

// The work dir's entries tagged `from` in the index, flagged anew; none, no write (a part's git may hold the index).
function mark(cwd: string, from: 'H' | 'S', flag: string, env?: NodeJS.ProcessEnv): void {
  const files = gitList(cwd, ['ls-files', '-v', '--', WORK_DIR], env).filter(l => l.startsWith(`${from} `)).map(l => l.slice(2));
  if (files.length) git(cwd, ['update-index', flag, '-z', '--stdin'], files.join('\0'), env);
}

// The work dir out of every git listing a gate reads: new files by the repository's own exclude file, tracked ones by skip-worktree until `showOwn`.
export function hideOwn(cwd: string): void {
  const file = git(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude']);
  const text = existsSync(file) ? readFileSync(file, 'utf-8') : '';
  mkdirSync(dirname(file), { recursive: true });
  if (!text.split('\n').includes(OWN_LINE)) writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${OWN_LINE}\n`);
  mark(cwd, 'H', '--skip-worktree');
}
export const OWN_LINE = `/${WORK_DIR}/`;

// The tracked ones in sight again: to stage them, and for the person a halt hands the checkout to.
export const showOwn = (cwd: string, env?: NodeJS.ProcessEnv): void => mark(cwd, 'S', '--no-skip-worktree', env);

// The owned folders' files staged, on the index `env` names.
export function addOwned(cwd: string, dirs: string[], env: NodeJS.ProcessEnv = process.env): void {
  showOwn(cwd, env);
  const files = ownedFiles(cwd, dirs, env);
  if (files.length) execFileSync('git', ['--literal-pathspecs', '-c', 'core.hooksPath=/dev/null', 'add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], { cwd, env, input: files.join('\0'), stdio: ['pipe', 'ignore', 'pipe'] });
}

// The engine's commit; the work dir and the workflow's `owns` folders whatever the project ignores.
export function commitAll(cwd: string, subject: string, w?: Pick<Workflow, 'owns'>): string {
  // The owned folders first: it brings the work dir's entries back in sight for `add -A`.
  addOwned(cwd, [WORK_DIR, ...(w?.owns?.(cwd) ?? [])]);
  git(cwd, ['-c', 'core.hooksPath=/dev/null', 'add', '-A']);
  unstageNewGitlinks(cwd);
  git(cwd, ['-c', 'core.hooksPath=/dev/null', 'commit', '-q', '--allow-empty', '-m', subject]);
  return git(cwd, ['rev-parse', 'HEAD']);
}
