// Artifacts intact: what a handed-out agent may not change (the brief as handed out, the gate history but its own FAIL rows) is set back and fails its try, and a moved HEAD halts until it is back; the hand-out record is a git object under a per-worktree ref.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { addOwned, git, unstageNewGitlinks } from './commit.js';
import { lf, posixPath } from './os.js';
import { HISTORY, parseRow } from './history.js';
import { agentDir, fileOf, promptDir, scratchDir } from './scratch.js';
import { USAGE, type Usage } from './usage.js';
import { WORK_DIR, type Check, type Workflow } from './workflow.js';

export interface Dispatch { label: string }
// What the gate holds the tree to and what the Stop hook reads beside its prompt: the workflow that handed out, the step, HEAD, the audit log, each dispatched label, the parts started and passed, the work tree and the brief the step started from (none in a record older than the brief's: unjudged); no path of the checkout, so a copied or moved one names its own files. A record without its tree is a halted one: it holds no HEAD, its brief is routed but not judged, and it exempts no uncommitted `.xp-engine/` edit.
export interface Handout { workflow?: string; step: string; head: string; history: string; dispatched: Dispatch[]; started: string[]; passed: string[]; tree?: string; brief?: Brief }
// The brief by its path, relative to the checkout (absolute in an older record), and its text.
export interface Brief { path: string; text: string }

const REF = 'refs/worktree/xp/handout';
// The pointer beside the prompt files: the checkout they belong to, for the Stop hook; forged, it finds no hand-out and the hook passes the agent to the driver's verify.
const CWD_FILE = 'cwd';
// A file's text; none, or no file there (a directory an agent made), is empty.
export const read = (path: string): string => (existsSync(path) && statSync(path).isFile() ? readFileSync(path, 'utf-8') : '');

// The target of the link HEAD holds at a path; undefined when it holds none.
const linkAtHead = (cwd: string, rel: string): string | undefined =>
  git(cwd, ['ls-tree', 'HEAD', '--', rel]).startsWith('120000 ') ? git(cwd, ['cat-file', '-p', `HEAD:${rel}`]) : undefined;

// The first part of a checkout's path that is no plain folder (the last: no plain file), HEAD's own link followed: what git lands there, or the box reads, is not the text the host reads.
function inTheWay(cwd: string, path: string): string | undefined {
  const parts = posixPath(relative(cwd, path)).split('/');
  if (parts[0] === '..') return undefined;
  for (const i of parts.keys()) {
    const rel = parts.slice(0, i + 1).join('/'), at = join(cwd, rel);
    const s = lstatSync(at, { throwIfNoEntry: false });
    if (!s) return undefined;
    if (s.isSymbolicLink() && readlinkSync(at) === linkAtHead(cwd, rel)) return inTheWay(cwd, resolve(dirname(at), readlinkSync(at), ...parts.slice(i + 1)));
    if (!(i === parts.length - 1 ? s.isFile() : s.isDirectory())) return at;
  }
  return undefined;
}

// The one way the engine reads, sets back and adds to its own files among an agent's: never through a link the agent made.
export const standsAs = (cwd: string, path: string, text: string): boolean => !inTheWay(cwd, path) && read(path) === text;
export function setBack(cwd: string, path: string, text: string): void {
  for (let at = inTheWay(cwd, path); at; at = inTheWay(cwd, path)) rmSync(at, { recursive: true, force: true });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
export function addLine(cwd: string, path: string, line: string): void {
  if (inTheWay(cwd, path)) setBack(cwd, path, read(path));
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, line);
}
const isHandout = (v: unknown): v is Handout =>
  v !== null && typeof v === 'object' && ['step', 'head', 'history'].every(k => typeof (v as Record<string, unknown>)[k] === 'string')
  && ['dispatched', 'started', 'passed'].every(k => Array.isArray((v as Record<string, unknown>)[k]));

const transcriptFile = (cwd: string, label: string): string => join(scratchDir(cwd), `transcript-${fileOf(label)}.txt`);
const usageFile = (cwd: string, label: string): string => join(scratchDir(cwd), `usage-${fileOf(label)}.json`);
const sessionFile = (cwd: string, label: string): string => join(scratchDir(cwd), `session-${fileOf(label)}.txt`);
const countedFile = (cwd: string, label: string): string => join(scratchDir(cwd), `counted-${fileOf(label)}.json`);

export const headOf = (cwd: string): string => execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf-8' }).trim();

// The hand-out as recorded now: HEAD and the audit log taken fresh, the starting tree and brief kept from the step's live one at this HEAD (after a halt both are taken afresh); a dispatched label's noted transcript, usage and counted calls are dropped.
export function recordHandout(w: Pick<Workflow, 'name'>, cwd: string, step: string, r: { brief: string; dispatched: Dispatch[]; started?: string[]; passed?: string[] }): void {
  const prior = handoutOf(w, cwd);
  const head = headOf(cwd);
  const history = read(join(cwd, HISTORY));
  for (const d of r.dispatched) for (const f of [transcriptFile(cwd, d.label), usageFile(cwd, d.label), countedFile(cwd, d.label)]) rmSync(f, { force: true });
  const kept = prior?.step === step && prior.head === head && prior.tree ? prior : undefined;
  writeFileSync(join(promptDir(cwd), CWD_FILE), cwd);
  writeRecord(cwd, { workflow: w.name, step, head, history, dispatched: r.dispatched, started: r.started ?? [], passed: r.passed ?? [], tree: kept?.tree ?? workTree(cwd), brief: kept?.brief ?? { path: relative(cwd, r.brief), text: read(r.brief) } });
}

const writeRecord = (cwd: string, record: Handout): void => { git(cwd, ['update-ref', REF, git(cwd, ['hash-object', '-w', '--stdin'], JSON.stringify(record))]); };

// The brief: the one this workflow's standing hand-out recorded, whatever the agents left of the briefs (after a halt, while its file is there: a person who removes it moves on); else (none, or an older record's) the workflow's.
export function handedBrief(w: Pick<Workflow, 'name' | 'brief'>, cwd: string): string | null {
  const pending = handoutOf(w, cwd);
  const path = pending?.brief && resolve(cwd, pending.brief.path);
  return path && (pending.tree || existsSync(path)) ? path : w.brief(cwd);
}

// The engine's HALT row is the record's: the agents' PASS and HALT rows taken out first, the row appended, the log as it stands recorded.
export function haltRecorded(cwd: string, append: () => void): void {
  const pending = pendingHandout(cwd);
  if (pending) historyProblem(cwd, pending.history);
  append();
  if (pending) writeRecord(cwd, { ...pending, history: read(join(cwd, HISTORY)) });
}

// The step's halt ends its hand-out's hold: the tree dropped, so the record is a halted one and the checkout the person's (a play's halt leaves it: a sibling may still work); the next hand-out takes the brief as it stands, an agent's leftover edit included. Halted before a verify, its agents never ended: none is kept as finished.
export function endHold(w: Pick<Workflow, 'name'>, cwd: string, verified = false): void {
  const pending = handoutOf(w, cwd);
  if (pending?.tree) writeRecord(cwd, { ...pending, tree: undefined, dispatched: verified ? pending.dispatched : [] });
}

// An index copied with its mtime: git checks by content only an entry as new as its index file, and a fresh mtime would hide a same-size edit of that second.
export function copyIndex(from: string, to: string): void {
  copyFileSync(from, to);
  const { atime, mtime } = statSync(from);
  utimesSync(to, atime, mtime);
}

// The checkout's own index copied (none when it has none): git on the copy leaves the checkout's staging as the person left it.
export function copyCheckoutIndex(cwd: string, to: string): void {
  const real = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-path', 'index'], { cwd, encoding: 'utf-8' }).trim();
  if (existsSync(real)) copyIndex(real, to); else rmSync(to, { force: true });
}

// The tree git would commit now (no ignored files but the work dir's, no new nested repos or audit log), staged on an index copy: same id, same bytes.
export const treeId = (cwd: string): string => treeOf(cwd, []);

// The tree without the work dir: a usage row or a scratch file changes `treeId`, never this.
export const workTree = (cwd: string): string => treeOf(cwd, [WORK_DIR]);

function treeOf(cwd: string, drop: string[]): string {
  // One copy per process: parts run at once, and git locks an index while it adds.
  const index = join(scratchDir(cwd), `tree-index-${process.pid}`);
  copyCheckoutIndex(cwd, index);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    addOwned(cwd, [WORK_DIR], env);
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'add', '-A', '--', ':/'], { cwd, env, stdio: 'ignore' });
    unstageNewGitlinks(cwd, env);
    execFileSync('git', ['rm', '--cached', '-q', '--ignore-unmatch', '--', `:/${HISTORY}`], { cwd, env, stdio: 'ignore' });
    if (drop.length) execFileSync('git', ['rm', '--cached', '-r', '-q', '--ignore-unmatch', '--', ...drop.map(d => `:/${d}`)], { cwd, env, stdio: 'ignore' });
    return execFileSync('git', ['write-tree'], { cwd, env, encoding: 'utf-8' }).trim();
  } finally {
    rmSync(index, { force: true });
  }
}

// The checkout a prompt file was handed out in; empty without the pointer.
export const checkoutOf = (promptFile: string): string => read(join(dirname(promptFile), CWD_FILE));

// The record under the checkout's ref; none, or an older shape, is no hand-out; any other read failure throws (else the step restarts at attempt 0 forever).
export function pendingHandout(cwd: string): Handout | undefined {
  let text: string;
  try { text = git(cwd, ['cat-file', '-p', REF]); } catch (e) {
    if (/not a valid object name|not a git repository/i.test(String((e as Error).message))) return undefined;
    throw e;
  }
  const parsed: unknown = JSON.parse(text);
  return isHandout(parsed) ? parsed : undefined;
}

// The pending hand-out when this workflow made it, or an older engine's that names none (an update mid-hand-out keeps the agent's work): another workflow's is none, judged by no gate of this one.
export function handoutOf(w: Pick<Workflow, 'name'>, cwd: string): Handout | undefined {
  const pending = pendingHandout(cwd);
  return pending && (pending.workflow ?? w.name) === w.name ? pending : undefined;
}

// A dispatched agent's transcript, named by its Stop hook: what verify reads into the ledger; nothing pending, nothing noted.
export function noteTranscript(cwd: string, label: string, transcript: string): void {
  if (pendingHandout(cwd)) writeFileSync(transcriptFile(cwd, label), transcript);
}

export const transcriptOf = (cwd: string, label: string): string | undefined => read(transcriptFile(cwd, label)) || undefined;

// A dispatched agent's usage, read by its harness from the process: what verify records when no transcript is noted.
export function noteUsage(cwd: string, label: string, usage: Usage): void {
  if (pendingHandout(cwd)) writeFileSync(usageFile(cwd, label), JSON.stringify(usage));
}

export const usageNoted = (cwd: string, label: string): Usage | undefined => {
  const text = read(usageFile(cwd, label));
  return text ? JSON.parse(text) as Usage : undefined;
};

// The noted usage gone once in the ledger: a second read adds no row.
export const dropUsageNoted = (cwd: string, label: string): void => rmSync(usageFile(cwd, label), { force: true });

// The transcript calls a label's usage rows already hold: the attempt's later reads count only the rest.
export function noteCounted(cwd: string, label: string, ids: string[]): void {
  writeFileSync(countedFile(cwd, label), JSON.stringify(ids));
}

export const countedOf = (cwd: string, label: string): string[] => {
  const text = read(countedFile(cwd, label));
  return text ? JSON.parse(text) as string[] : [];
};

// The session a harness started for a label: kept across the label's attempts (a retry continues it), gone when the step lands or a fresh box home is seeded for it.
export function noteSession(cwd: string, label: string, id: string): void {
  if (pendingHandout(cwd)) writeFileSync(sessionFile(cwd, label), id);
}

export const sessionOf = (cwd: string, label: string): string | undefined => read(sessionFile(cwd, label)) || undefined;

// Every label's kept session dropped: the home that held them is gone.
export const dropSessions = (cwd: string): void => { for (const f of readdirSync(scratchDir(cwd)).filter(f => f.startsWith('session-'))) rmSync(join(scratchDir(cwd), f), { force: true }); };

// The step landed, or the history it was handed out on was rewritten (`clearHandout` in CONTRACT.md): its record, the pointer, its prompt files, every noted transcript, usage, session and counted call, and the agents' scratch go.
export function clearHandout(cwd: string): void {
  git(cwd, ['update-ref', '-d', REF]);
  for (const dir of [scratchDir(cwd), promptDir(cwd)]) for (const f of readdirSync(dir).filter(f => f === CWD_FILE || /^(prompt|transcript|usage|session|counted)-/.test(f))) rmSync(join(dir, f), { force: true });
  emptyAgentDir(cwd);
}

// The agents' scratch emptied, the folder kept (the box mounts it); a folder an agent made read-only opened first.
function emptyAgentDir(cwd: string): void {
  const dir = agentDir(cwd);
  spawnSync('chmod', ['-R', 'u+rwx', dir], { stdio: 'ignore' });
  for (const f of readdirSync(dir)) rmSync(join(dir, f), { recursive: true, force: true });
}

// The rows appended to the audit log after `base`, line endings as `rows` reads them.
const appended = (now: string, base: string): string[] => lf(now.slice(base.length)).split('\n');

const passOrHalt = (row: string): boolean => ['PASS', 'HALT'].includes(parseRow(row)?.status ?? '');

// The engine's two logs as a gate finds them; called after it, a log its commands removed or cut (a clean of the files git ignores) is written back: the tries and the tokens still count.
export function holdLogs(cwd: string): () => void {
  const logs = [HISTORY, USAGE].map(f => join(cwd, f)).map(path => ({ path, text: read(path) }));
  return () => { for (const { path, text } of logs) if (!read(path).startsWith(text)) setBack(cwd, path, text); };
}

// The history must still start with the handed-out one (else it is restored, so the attempt count survives); an appended PASS or HALT row is taken out.
function historyProblem(cwd: string, base: string): string | null {
  const path = join(cwd, HISTORY);
  const now = read(path);
  if (inTheWay(cwd, path) || !now.startsWith(base)) { setBack(cwd, path, base); return `${HISTORY} rewritten since hand-out: restored`; }
  const rows = appended(now, base);
  if (!rows.some(passOrHalt)) return null;
  writeFileSync(path, base + rows.filter(r => !passOrHalt(r)).join('\n'));
  return `${HISTORY}: a PASS or HALT row was appended since hand-out: taken out`;
}

// The halt while this workflow's live hand-out stands and HEAD moved: commits are the engine's, so nothing routes on a commit no gate judged, an agent's or a person's; no row, so it stands on every relaunch until HEAD is back or the hand-out is dropped; after a halt a commit is a person's, and routes.
export function movedOf(w: Pick<Workflow, 'name'>, cwd: string): string | undefined {
  const pending = handoutOf(w, cwd);
  if (!pending?.tree || headOf(cwd) === pending.head) return undefined;
  return `HEAD moved during ${pending.step}: commits are the engine's; set it back with git reset --soft ${pending.head}, or keep the commits with git update-ref -d ${REF} (the step is handed out afresh on them; its tries, sessions and the agents' scratch carry on), then start again`;
}

// Tracked files hidden from `git add -A` (skip-worktree tag S, assume-unchanged lowercase), the engine's own mark on the work dir aside (`hideOwn`): the commit would drop a change the gate saw.
function hiddenProblem(cwd: string): string | null {
  const hidden = execFileSync('git', ['ls-files', '-v', '-z'], { cwd, encoding: 'utf-8', maxBuffer: Infinity }).split('\0').filter(l => /^[Sa-z]/.test(l) && !l.startsWith(`S ${WORK_DIR}/`)).map(l => l.slice(2));
  return hidden.length ? `hidden index entries (skip-worktree or assume-unchanged): ${hidden.join(', ')}` : null;
}

// The brief must read as handed out (else it is restored, so the step keeps its brief): an agent deleting it moves no work to the next brief; none recorded, none judged.
function briefProblem(cwd: string, brief: Brief | undefined): string | null {
  if (!brief) return null;
  const path = resolve(cwd, brief.path);
  if (standsAs(cwd, path, brief.text)) return null;
  setBack(cwd, path, brief.text);
  return `${posixPath(relative(cwd, path))} changed since hand-out: restored`;
}

// Empty when nothing this workflow handed out is pending (a deterministic step) or nothing changed.
export function artifactChecks(w: Pick<Workflow, 'name'>, cwd: string): Check[] {
  const pending = handoutOf(w, cwd);
  if (!pending) return [];
  const problems = [briefProblem(cwd, pending.tree ? pending.brief : undefined), historyProblem(cwd, pending.history), hiddenProblem(cwd)];
  return problems.filter(p => p !== null).map(message => ({ id: 'artifacts', status: 'FAIL', message }));
}
