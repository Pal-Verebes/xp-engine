// The sandbox's workspace: the handed tree in a plain directory with its own index; in the box its `.git` is a read-only one-commit repository.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, posix } from 'node:path';
import { copyCheckoutIndex, copyIndex, headOf, pendingHandout, treeId, workTree } from './artifacts.js';
import { harnesses } from './harness.js';
import { stilled } from './sandbox.js';
import { addOwned, git, gitList, linksOf, NO_RECURSE, OWN_LINE, pathOf } from './commit.js';
import { alive, copiesDir, sandboxDir, scratchDir } from './scratch.js';
import { check, outsideOf, WORK_DIR, type Check, type Workflow } from './workflow.js';

export const workspaceDir = (cwd: string): string => join(sandboxDir(cwd), 'workspace');
// The box's `.git`, one commit (`tipOf`), mounted read-only: outside the sandbox's subtree, so no agent moves what a box command reads of git.
export const headRepo = (cwd: string): string => join(scratchDir(cwd), 'workspace.git');
// Outside the sandbox's subtree: the agent cannot touch what bring-back compares against; named by the checkout's object format, so a repository rebuilt in the other one never reads it.
const indexOf = (cwd: string): string => join(scratchDir(cwd), `workspace.${git(cwd, ['rev-parse', '--show-object-format'])}.index`);

const lockFile = (cwd: string, name: string): string => join(scratchDir(cwd), `${name}.lock`);
// A lock's holder's pid, undefined when nobody holds it.
const holderOf = (lock: string): string | undefined => { try { return readFileSync(lock, 'utf-8'); } catch { return undefined; } };

// A named lock across the engine's processes, its release returned; a lock its holder died in is taken over, one this process holds refused (waiting on it would never end).
export function acquire(cwd: string, name: string): () => void {
  const lock = lockFile(cwd, name);
  for (;;) {
    try { writeFileSync(lock, String(process.pid), { flag: 'wx' }); break; } catch { /* held */ }
    const holder = holderOf(lock);
    if (holder === String(process.pid)) throw new Error(`the ${name} is already in use by this process`);
    if (holder && !alive(Number(holder))) rmSync(lock, { force: true });
    else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  return () => rmSync(lock, { force: true });
}

const SYNC = 'workspace';
// A sync under way, its lock held by a live process (or not yet signed).
export function syncing(cwd: string): boolean {
  const holder = holderOf(lockFile(cwd, SYNC));
  return holder === '' || (holder !== undefined && alive(Number(holder)));
}

// One sync of the workspace at a time (a part's gate, the Stop hook, the relay share its index and the checkout's), the box's processes stopped meanwhile.
function exclusive<T>(cwd: string, fn: () => T): T {
  const release = acquire(cwd, SYNC);
  try { return stilled(cwd, fn); } finally { release(); }
}

// The environment of git on another index than the checkout's.
const onIndex = (index: string): NodeJS.ProcessEnv => ({ ...process.env, GIT_INDEX_FILE: index });

// Git in the checkout on another index, never into a submodule, one value or none out (a list of names is `gitList`'s).
const gitOn = (cwd: string, index: string, args: string[], input?: string): string => git(cwd, [...NO_RECURSE, ...args], input, onIndex(index));

// A tree into a directory as its index says it was: changed and dropped files follow the tree, untracked ones stay.
const fill = (cwd: string, index: string, dir: string, tree: string): void => { gitOn(cwd, index, ['--work-tree', dir, 'read-tree', '-u', '--reset', tree]); };

// A hand-out that is no retry, the checkout's tree alone: what no bring-back took goes, ignored output stays, as the bring-back's ignore reads it.
const clean = (cwd: string, index: string, ws: string): void => { gitOn(cwd, index, ['-c', `core.excludesFile=${join(headRepo(cwd), 'info', 'exclude')}`, '--work-tree', ws, 'clean', '-fdq']); };

// A retry's two-way merge onto the workspace, its `.xp/` set back to its index first (the checkout's own: an agent's edit there never blocks the merge), its index's file stamps read: bring-back sets the engine's own entries without them.
const merge = (cwd: string, index: string, ws: string): void => {
  const own = gitList(cwd, ['ls-files', '--', WORK_DIR], onIndex(index));
  if (own.length) gitOn(cwd, index, ['--work-tree', ws, 'checkout-index', '-f', '-z', '--stdin'], own.join('\0'));
  gitOn(cwd, index, ['--work-tree', ws, 'update-index', '-q', '--refresh']);
  gitOn(cwd, index, ['--work-tree', ws, 'read-tree', '-m', '-u', gitOn(cwd, index, ['write-tree']), treeId(cwd)]);
};

// The head repository's info/exclude, which the bring-back and the box's git read and no agent writes: the work dir, each harness's session files, then the human's global git ignore (core.excludesFile, else the XDG default).
function seedExclude(repo: string): void {
  const configured = spawnSync('git', ['config', '--path', '--get', 'core.excludesFile'], { encoding: 'utf-8' }).stdout.trim();
  const file = configured || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'git', 'ignore');
  const own = [OWN_LINE, ...harnesses().flatMap(h => h.sandbox.ignore ?? [])];
  mkdirSync(join(repo, 'info'), { recursive: true });
  appendFileSync(join(repo, 'info', 'exclude'), `${own.map(p => `${p}\n`).join('')}${existsSync(file) ? readFileSync(file, 'utf-8') : ''}`);
}

// The engine's ref to the box's commit at a hand-out, in the checkout.
const HANDED = 'refs/worktree/xp/handed';

// The commit the box's git shows: the checkout's HEAD, or at a hand-out a parentless commit of the handed tree; a fixed date, so a tree gives one commit.
function tipOf(cwd: string, handed?: string): string {
  if (!handed) return 'HEAD';
  const env = { ...process.env, GIT_AUTHOR_DATE: '@0 +0000', GIT_COMMITTER_DATE: '@0 +0000' };
  const commit = execFileSync('git', ['-c', 'user.name=xp-engine', '-c', 'user.email=xp-engine@localhost', 'commit-tree', '--no-gpg-sign', handed, '-m', 'the handed tree'], { cwd, env, encoding: 'utf-8' }).trim();
  git(cwd, ['update-ref', HANDED, commit]);
  return HANDED;
}

// The box's `.git`: one commit (`tipOf`), or HEAD `depth` deep, on the checkout's branch, its index with `tree`'s stamps, so `git diff`/`status` inside show the work as changes; one process at a time.
function layHead(cwd: string, tree: string, handed?: string, depth?: () => number): void {
  const release = acquire(cwd, 'head');
  try { lay(cwd, tree, handed, depth); } finally { release(); }
}

function lay(cwd: string, ws: string, handed?: string, depth = (): number => 1): void {
  const repo = headRepo(cwd);
  const on = (args: string[]): string => execFileSync('git', ['--git-dir', repo, '-c', 'core.hooksPath=/dev/null', ...NO_RECURSE, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf-8' }).trim();
  const tip = tipOf(cwd, handed);
  const head = git(cwd, ['rev-parse', tip]);
  if (spawnSync('git', ['--git-dir', repo, 'rev-parse', '-q', '--verify', 'HEAD'], { encoding: 'utf-8' }).stdout.trim() === head) return;
  // Made anew at every new commit, in place (the box mounts the folder): no earlier commit's objects or reflog stay for an agent to read.
  mkdirSync(repo, { recursive: true });
  for (const e of readdirSync(repo)) rmSync(join(repo, e), { recursive: true, force: true });
  // The checkout's object format: a SHA-256 repository fetches into no SHA-1 one; no template, so no human's hook enters the box and `info/` is the engine's.
  execFileSync('git', ['init', '-q', '--bare', '--template=', `--object-format=${git(cwd, ['rev-parse', '--show-object-format'])}`, repo]);
  on(['config', 'core.bare', 'false']);
  seedExclude(repo);
  on(['fetch', '-q', '--no-tags', `--depth=${depth()}`, cwd, tip]);
  const branch = spawnSync('git', ['symbolic-ref', '-q', 'HEAD'], { cwd, encoding: 'utf-8' }).stdout.trim();
  if (branch) { on(['symbolic-ref', 'HEAD', branch]); on(['update-ref', branch, head]); } else on(['update-ref', '--no-deref', 'HEAD', head]);
  on(['--work-tree', ws, 'read-tree', 'HEAD']);
  // The engine's own files out of the box's status, as of the checkout's (`hideOwn`): the audit log the workspace leaves out is no deletion.
  const own = gitList(cwd, ['--git-dir', repo, 'ls-files', '--', WORK_DIR]);
  if (own.length) on(['update-index', '--skip-worktree', '--', ...own]);
  on(['--work-tree', ws, 'update-index', '-q', '--refresh']);
}

// The workspace (or, for a mirror, the checkout) staged on an index as the bring-back reads it: the head repository's ignores, `.xp/` and every gitlink the index holds out (the checkout's own go back in), so git never runs inside a repository the agent made.
function stageWorkspace(cwd: string, index: string, dir = workspaceDir(cwd)): void {
  const subs = linksOf(gitList(cwd, ['ls-files', '-s'], onIndex(index))).map(p => `:(exclude,literal)${p}`);
  gitOn(cwd, index, ['-c', `core.excludesFile=${join(headRepo(cwd), 'info', 'exclude')}`, '--work-tree', dir, 'add', '-A', '--', '.', ...subs]);
  gitOn(cwd, index, ['rm', '--cached', '-r', '-q', '-f', '--ignore-unmatch', '--', WORK_DIR]);
}

// The workspace's tree as bring-back stages it, wherever a sandbox runs the gates' box commands; undefined without one, or if git cannot read it.
export function boxTree(w: Workflow, cwd: string): string | undefined {
  const index = indexOf(cwd);
  if (!w.sandbox?.(cwd) || !existsSync(index)) return undefined;
  const copy = `${index}.left-${process.pid}`;
  return exclusive(cwd, () => {
    try {
      copyIndex(index, copy);
      stageWorkspace(cwd, copy);
      return gitOn(cwd, copy, ['write-tree']);
    } catch {
      return undefined;
    } finally {
      rmSync(copy, { force: true });
    }
  });
}

// A try's tree id: the workspace's under a sandbox its agents work in, else (or if git cannot read it) the checkout's.
export const leftTree = (w: Workflow, cwd: string): string => (!outsideOf(w, cwd) && boxTree(w, cwd)) || workTree(cwd);

// The workspace set back to its index's tree: the tracked files changed or removed since, `.xp/` and gitlinks aside (no git runs inside a repository the agent made), written back; then the untracked ones go, ignored output kept.
function setBack(cwd: string, index: string, ws: string): void {
  const moved = gitList(cwd, ['--work-tree', ws, 'diff-files', '--ignore-submodules=all', '--name-only', '--', '.', `:!${WORK_DIR}`], onIndex(index));
  if (moved.length) gitOn(cwd, index, ['--work-tree', ws, 'checkout-index', '-f', '-z', '--stdin'], moved.join('\0'));
  clean(cwd, index, ws);
}

// After a gate whose bring-back passed, no agent working: the workspace set back to the judged tree, since box commands' changes are never an agent's work.
export function dropUntaken(w: Workflow, cwd: string, back: Check[]): void {
  const index = indexOf(cwd);
  if (!back.length && w.sandbox?.(cwd) && existsSync(index)) exclusive(cwd, () => { setBack(cwd, index, workspaceDir(cwd)); });
}

// A box its agents work outside of holds no agent work (`outsideOf`): its agents work in the checkout, nothing comes back, nothing is handed out.
// Before each gate: the workspace's tracked and non-ignored files set to the checkout as a bring-back would stage it (on HEAD's index when it has none), ignored files kept; a link out of the project fails the attempt.
export function mirror(w: Traced, cwd: string): Check[] {
  if (!outsideOf(w, cwd)) return [];
  const [index, ws] = [indexOf(cwd), workspaceDir(cwd)];
  const next = `${index}.mirror`, { history } = w, depth = history && ((): number => history(cwd));
  return exclusive(cwd, () => {
    try {
      layHead(cwd, ws, undefined, depth);
      if (existsSync(index)) copyIndex(index, next); else gitOn(cwd, next, ['read-tree', 'HEAD']);
      const base = gitOn(cwd, next, ['write-tree']);
      stageWorkspace(cwd, next, cwd);
      const link = escapingLink(cwd, base, gitOn(cwd, next, ['write-tree']));
      if (link) return [check('workspace', link)];
      fill(cwd, index, ws, gitOn(cwd, next, ['write-tree']));
      clean(cwd, index, ws);
      fillSubmodules(cwd, gitOn(cwd, index, ['write-tree']), ws, `${index}.sub`);
      layHead(cwd, ws, undefined, depth);
      return [];
    } catch (e) {
      return [check('workspace', (e as Error).message)];
    } finally {
      rmSync(next, { force: true });
    }
  });
}

// A folder's workflow (`folder.ts`): git in its box shows HEAD's own commits, this many deep, the work as changes over them; any other's one commit of the handed tree.
export type Traced = Workflow & { history?: (cwd: string) => number };

// The tree the agent is handed, after its prompts are written (a step's context may change the tree); a retry's is merged in, so the agent's work stays where the checkout did not move (a bring-back that failed brought nothing).
// `settle`: a retry's merge then set back, under the same lock (a lone unit's Stop-hook gate, no other agent working).
export function handOut(w: Traced, cwd: string, retry = false, settle = false): void {
  if (!w.sandbox?.(cwd)) return;
  const [index, ws] = [indexOf(cwd), workspaceDir(cwd)];
  mkdirSync(ws, { recursive: true });
  // The point the head repository is mounted on, the human's.
  if (!lstatSync(join(ws, '.git'), { throwIfNoEntry: false })) mkdirSync(join(ws, '.git'));
  if (outsideOf(w, cwd)) return;
  exclusive(cwd, () => {
    const handed = treeId(cwd);
    if (retry && existsSync(index)) { merge(cwd, index, ws); if (settle) setBack(cwd, index, ws); }
    else { fill(cwd, index, ws, handed); clean(cwd, index, ws); }
    fillSubmodules(cwd, handed, ws, `${index}.sub`);
    // The checkout's own commits stand for the whole step: no other run's hand-out changes git under a gate.
    const { history } = w;
    if (history) layHead(cwd, ws, undefined, () => history(cwd)); else layHead(cwd, ws, handed);
  });
}

// A tree's links, path to target.
const linksIn = (cwd: string, tree: string): Map<string, string> =>
  new Map(gitList(cwd, ['ls-tree', '-r', tree]).filter(e => e.startsWith('120000 ')).map(e => [pathOf(e), git(cwd, ['cat-file', '-p', e.slice(0, e.indexOf('\t')).split(' ')[2]])] as const));

// A link of `tree` whose target, followed through the tree's other links (git writes targets with `/`), leaves the project, loops or enters `.git` or `.xp/`, unless `base` (the handed tree) holds it so already: the host follows links when it reads the checkout.
function escapingLink(cwd: string, base: string, tree: string): string | null {
  if (base === tree) return null;
  const [was, now] = [linksIn(cwd, base), linksIn(cwd, tree)];
  for (const [path, target] of now) {
    const why = followed(now, path);
    if (why && (was.get(path) !== target || followed(was, path) !== why)) return `${path} ${why} (${target})`;
  }
  return null;
}

// A folder of `tree` git would open as a repository (its is_git_directory: HEAD beside objects and refs) holding a path the attempt added or changed; else null.
function bareRepo(cwd: string, tree: string, changed: Map<string, string>): string | null {
  const kept = [...changed].filter(([, entry]) => !entry.startsWith('000000 ')).map(([path]) => path);
  if (!kept.length) return null;
  const names = new Set(gitList(cwd, ['ls-tree', '-r', '-t', '--name-only', tree]));
  const folders = new Set(kept.flatMap(path => path.split('/').slice(0, -1).map((_, i, parts) => `${parts.slice(0, i + 1).join('/')}/`)));
  const repo = ['', ...folders].find(d => ['HEAD', 'objects', 'refs'].every(n => names.has(`${d}${n}`)));
  return repo === undefined ? null : repo.replace(/\/$/, '') || '.';
}

// What the bring-back cannot land of the attempt's tree: a repository the agent made (a gitlink, or one `bareRepo` finds), a link `escapingLink` refuses, a file `hidden`; else null.
function unlandable(cwd: string, index: string, base: string, tree: string): string | null {
  const changed = changes(cwd, base, tree);
  const repo = [...changed].find(([, entry]) => entry.startsWith('160000 '))?.[0] ?? bareRepo(cwd, tree, changed);
  if (repo) return `${repo} is a repository inside the workspace: no commit holds one; remove it, or its .git`;
  return escapingLink(cwd, base, tree) ?? hidden(cwd, index, base, changed);
}

// A file the workspace holds that only an ignore file the attempt wrote hides, the handed tree's ignore files not: a box command would judge it, the commit never hold it.
// Listed folder by folder (`--directory`), a folder the handed rules do not match then file by file: their `*.pyc` matches no folder, and `node_modules/` is never walked.
function hidden(cwd: string, index: string, base: string, changed: Map<string, string>): string | null {
  if (![...changed].some(([path, entry]) => posix.basename(path) === '.gitignore' && !entry.startsWith('000000 '))) return null;
  const exclude = ['-c', `core.excludesFile=${join(headRepo(cwd), 'info', 'exclude')}`];
  const ignored = (args: string[]): string[] => gitList(cwd, [...exclude, '--work-tree', workspaceDir(cwd), 'ls-files', '-o', '-i', '--exclude-standard', ...args], onIndex(index));
  const rules = mkdtempSync(join(tmpdir(), 'xp-engine-ignores-'));
  // The paths the handed tree's ignore files do not ignore.
  const loose = (paths: string[]): string[] => {
    if (!paths.length) return [];
    const r = spawnSync('git', [...NO_RECURSE, ...exclude, '--work-tree', rules, 'check-ignore', '--no-index', '--stdin', '-z'], { cwd, input: paths.join('\0'), encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0 && r.status !== 1) throw new Error(r.stderr.trim() || 'git check-ignore failed');
    const handed = new Set(r.stdout.split('\0'));
    return paths.filter(p => !handed.has(p));
  };
  try {
    layTree(cwd, base, rules, [':(glob)**/.gitignore']);
    const first = loose(ignored(['--directory']));
    const folders = first.filter(p => p.endsWith('/')).map(p => `:(literal)${p}`);
    const file = [...first.filter(p => !p.endsWith('/')), ...loose(folders.length ? ignored(['--', ...folders]) : [])][0];
    return file ? `${file} is hidden by an ignore line this attempt wrote: no commit would hold it; remove the file or the line` : null;
  } finally { rmSync(rules, { recursive: true, force: true }); }
}

// A link's target walked part by part from its folder, each part that is another link replaced by that link's target, as the kernel resolves, up to 40 links: why it fails, else null.
function followed(links: Map<string, string>, path: string): string | null {
  const at = posix.dirname(path) === '.' ? [] : posix.dirname(path).split('/');
  const todo = (links.get(path) as string).split('/');
  if (posix.isAbsolute(links.get(path) as string)) return 'links outside the project';
  for (let hops = 1; todo.length;) {
    const part = todo.shift() as string;
    if (part === '..' && !at.length) return 'links outside the project';
    if (part === '..') at.pop(); else if (part && part !== '.') at.push(part);
    const target = links.get(at.join('/'));
    if (target === undefined) continue;
    if (++hops > 40) return 'links in a loop';
    if (posix.isAbsolute(target)) return 'links outside the project';
    at.pop();
    todo.unshift(...target.split('/'));
  }
  return ['.git', WORK_DIR].includes(at[0]) ? `links into ${at[0]}` : null;
}

// Bring-back: the workspace into the checkout before a gate or relayed verb, unless a live hand-out was at another HEAD; the checkout's own changes since the hand-out win; the checkout's index untouched; a failure is the attempt's. `written`: after a folder's command, whose writes land from a box its agents work outside of too.
export function bringBack(w: Workflow, cwd: string, written = false): Check[] {
  const index = indexOf(cwd);
  const pending = pendingHandout(cwd);
  if (!w.sandbox?.(cwd) || (outsideOf(w, cwd) && !written) || !existsSync(index) || (pending?.tree && pending.head !== headOf(cwd))) return [];
  // Submodules as the checkout's again: an agent's edit inside one is never brought back, so no gate sees it.
  return exclusive(cwd, () => { const back = syncBack(cwd, index); fillSubmodules(cwd, treeId(cwd), workspaceDir(cwd), `${index}.sub`); return back; });
}

// Each path two trees differ in, with its entry in the second (mode 0 for a removal), as `--index-info` reads it.
function changes(cwd: string, from: string, to: string): Map<string, string> {
  const out = gitList(cwd, ['diff-tree', '-r', '--no-renames', from, to]);
  const entries = new Map<string, string>();
  for (let i = 0; i + 1 < out.length; i += 2) {
    const [, mode, , sha] = out[i].split(' ');
    entries.set(out[i + 1], `${mode} ${sha}`);
  }
  return entries;
}

// Everything the checkout changed since the hand-out (a gate's own file, a deletion, a person's edit) into the tree the checkout takes: where both sides changed a path, the checkout's entry.
function keepCheckoutOnly(cwd: string, next: string, base: string, checkout: string): void {
  const kept = [...changes(cwd, base, checkout)];
  if (kept.length) gitOn(cwd, next, ['update-index', '-z', '--index-info'], kept.map(([path, entry]) => `${entry}\t${path}\0`).join(''));
}

// The bring-back itself, under the lock.
function syncBack(cwd: string, index: string): Check[] {
  // On a copy of the workspace's index, kept only when the checkout took it: a failure leaves the hand-out's index, and the retry's merge keeps the agent's work.
  // The workspace's own tree is what it holds: saved without the checkout-only changes, so the retry hands them out and a later sync finds them again.
  // The checkout's side on a copy of its index: its staging stays as the person left it, the work unstaged as the same edits on the host leave it.
  const [next, own, mine] = [`${index}.next`, `${index}.own`, `${index}.mine`];
  copyIndex(index, next);
  copyCheckoutIndex(cwd, mine);
  try {
    const base = gitOn(cwd, next, ['write-tree']);
    addOwned(cwd, [WORK_DIR], onIndex(mine));
    gitOn(cwd, mine, ['add', '-A']);
    stageWorkspace(cwd, next);
    const refused = unlandable(cwd, next, base, gitOn(cwd, next, ['write-tree']));
    if (refused) return [check('workspace', refused)];
    const inside = editedSubmodule(cwd, workspaceDir(cwd), `${index}.edit`);
    if (inside) return [check('workspace', `${inside} is an edit inside a submodule: the engine lands none, and the retry is handed the checkout's`)];
    const engine = gitList(cwd, ['ls-files', '-s', '--', WORK_DIR], onIndex(mine));
    if (engine.length) gitOn(cwd, next, ['update-index', '-z', '--index-info'], engine.map(e => `${e}\0`).join(''));
    copyIndex(next, own);
    const checkout = gitOn(cwd, mine, ['write-tree']);
    keepCheckoutOnly(cwd, next, base, checkout);
    gitOn(cwd, mine, ['read-tree', '-m', '-u', checkout, gitOn(cwd, next, ['write-tree'])]);
    renameSync(own, index);
    return [];
  } catch (e) {
    return [check('workspace', String((e as Error).message))];
  } finally {
    rmSync(next, { force: true });
    rmSync(own, { force: true });
    rmSync(mine, { force: true });
    rmSync(`${index}.edit`, { force: true });
  }
}

// Every folder from `dir` down to `path`'s parent a plain folder or not yet there: the edit check reads no submodule under a link the box made.
const plainFolders = (dir: string, path: string): boolean =>
  path.split('/').slice(0, -1).every((_, i, parts) => lstatSync(join(dir, ...parts.slice(0, i + 1)), { throwIfNoEntry: false })?.isDirectory() ?? true);

// Each gitlink the checkout tracks and has initialized, filled as git would commit its work tree (tracked and new files, links, no ignored output), its other untracked files removed; then its own submodules the same way.
// Its entries under its path from `dir`, on an index of its own keyed by that path (`<index>.<hash>`, apart from an older engine's) kept between calls so only moved files are written: git writes and cleans from `dir` down, so a link the box swaps in on the way is replaced, never followed.
function fillSubmodules(cwd: string, tree: string, dir: string, index: string): void {
  const fillUnder = (repo: string, at: string, under: string): void => {
    const tracked = new Set(linksOf(gitList(repo, ['ls-files', '-s'])));
    for (const path of linksOf(gitList(repo, ['ls-tree', '-r', at]))) {
      const [sub, prefix] = [join(repo, path), `${under}${path}/`];
      const mine = `${index}.${createHash('sha1').update(prefix).digest('hex')}`;
      const placed = `${mine}.placed`;
      if (!tracked.has(path)) continue;
      rmSync(placed, { force: true });
      const work = existsSync(join(sub, '.git')) ? workTree(sub) : null;
      if (work) {
        gitOn(sub, placed, ['read-tree', `--prefix=${prefix}`, work]);
        fill(sub, mine, dir, gitOn(sub, placed, ['write-tree']));
        rmSync(placed, { force: true });
        gitOn(sub, mine, ['--work-tree', dir, 'clean', '-fdq', '--', `:(literal)${prefix}`]);
      } else gitOn(repo, placed, ['--work-tree', dir, 'clean', '-ffdxq', '--', `:(literal)${prefix}`]);
      // The folder itself as git checks out its gitlink, where no file made it: an uninitialized one's, cleaned whole, or one whose tree is empty.
      gitOn(repo, placed, ['update-index', '--add', '--cacheinfo', `160000,${git(repo, ['rev-parse', `${at}:${path}`])},${under}${path}`]);
      gitOn(repo, placed, ['--work-tree', dir, 'checkout-index', '-f', '-a']);
      rmSync(placed, { force: true });
      if (work) fillUnder(sub, work, prefix);
    }
  };
  fillUnder(cwd, tree, '');
}

// The first tracked file under an initialized submodule the workspace holds otherwise than the checkout (changed, gone or another type), nested ones included, or the submodule itself when its folder is gone, not a folder or under a link; else null.
function editedSubmodule(cwd: string, dir: string, index: string): string | null {
  for (const path of linksOf(gitList(cwd, ['ls-files', '-s'])).filter(p => existsSync(join(cwd, p, '.git')))) {
    const [sub, at] = [join(cwd, path), join(dir, path)];
    if (!plainFolders(dir, path) || !lstatSync(at, { throwIfNoEntry: false })?.isDirectory()) return path;
    // Its tracked files staged from a work tree on a copy of its index, untracked ones and nested submodules aside (checked on their own).
    const staged = (tree: string): string => {
      copyCheckoutIndex(sub, index);
      const nested = linksOf(gitList(sub, ['ls-files', '-s'], onIndex(index))).map(p => `:(exclude,literal)${p}`);
      gitOn(sub, index, ['--work-tree', tree, 'add', '-u', '--', '.', ...nested]);
      return gitOn(sub, index, ['write-tree']);
    };
    const moved = gitList(sub, ['diff-tree', '-r', '--name-only', staged(sub), staged(at)])[0] || editedSubmodule(sub, at, index);
    if (moved) return `${path}/${moved}`;
  }
  return null;
}

// A tree a box wrote removed, its read-only folders made writable first.
export function removeTree(dir: string): void {
  spawnSync('chmod', ['-R', 'u+rwx', dir], { stdio: 'ignore' });
  rmSync(dir, { recursive: true, force: true });
}

// A tree as a plain directory, filled where no box can write (a copy box mounts it), with what removes it.
function exported(cwd: string, tree: string): { dir: string; done: () => void } {
  const dir = mkdtempSync(join(copiesDir(cwd), 'export-'));
  const index = join(scratchDir(cwd), `${basename(dir)}.index`);
  const subs = `${index}.subs`;
  const done = (): void => { removeTree(dir); rmSync(index, { force: true }); rmSync(subs, { recursive: true, force: true }); };
  mkdirSync(subs);
  try { fill(cwd, index, dir, tree); fillSubmodules(cwd, tree, dir, join(subs, 'i')); } catch (e) { done(); throw e; }
  return { dir, done };
}

// A commit's tree as a plain directory for the callback; removed after.
export async function exportTree<T>(cwd: string, tree: string, fn: (dir: string) => T | Promise<T>): Promise<T> {
  const e = exported(cwd, tree);
  try { return await fn(e.dir); } finally { e.done(); }
}

// A folder's files as git would commit them, a tree in the checkout's repository, staged on a throwaway index; a gate's exec bit read whatever the checkout's core.fileMode.
export function folderTree(repo: string, dir: string): string {
  const index = join(mkdtempSync(join(tmpdir(), 'xp-engine-tree-')), 'index');
  try {
    gitOn(repo, index, ['-c', 'core.fileMode=true', '--work-tree', dir, 'add', '-A', '--', '.']);
    return gitOn(repo, index, ['write-tree']);
  } finally { rmSync(dirname(index), { recursive: true, force: true }); }
}

// A commit's paths (pathspecs) laid into dir exactly as committed, through a throwaway index, never `git archive`'s export-ignore or export-subst; the files laid, none when no path matches; any other git failure throws.
export function layTree(repo: string, rev: string, dir: string, paths: string[]): string[] {
  const index = join(mkdtempSync(join(tmpdir(), 'xp-engine-lay-')), 'index');
  try {
    gitOn(repo, index, ['read-tree', rev]);
    const files = gitList(repo, ['--work-tree', dir, 'ls-files', '--', ...paths], onIndex(index));
    if (files.length) gitOn(repo, index, ['--work-tree', dir, 'checkout-index', '-f', '-z', '--stdin'], files.join('\0'));
    return files;
  } finally { rmSync(dirname(index), { recursive: true, force: true }); }
}
