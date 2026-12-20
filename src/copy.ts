// A run's own copy of the project: `start` makes it in the cache, with a git of its own; `take` lays back what the run changed, `drop` lets its files go.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { readSpec, shellStep } from './folder.js';
import { accepted, governs, shipped, statOf, telling, walk, within, WORKFLOWS, type Project } from './mark.js';
import { PROJECT_DIR } from './own-harness.js';
import { boxNews, ENGINE_ROOT, sandboxSwitch, sandboxUp, stockSandbox, stopSandbox } from './sandbox.js';
import { isCopy, recordOf, RUN_BRIEFS, RUN_DIR, RUN_IN, runsDir, scratchPath } from './scratch.js';
import { WORK_DIR } from './workflow.js';
import { removeTree } from './workspace.js';

// What `run.json` beside a copy says: the project, the workflow, the input's name, the past case it plays again, the commit it began at.
interface Run { open: string; flow: string; input: string; past?: string; start: string }
// A past case: its input, and the state before it as files to leave out and files to put in place.
interface Before { without?: string[]; with?: Record<string, string> }
interface Case { name: string; input: string; before?: Before }

const makeFor = (file: string): string => { fs.mkdirSync(dirname(file), { recursive: true }); return file; };

// Git over the project and its copy: it obeys no GIT_* of the caller, starts no program a config names, and fetches nothing.
function git(cwd: string, args: string[], input?: string): Buffer {
  const own = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const r = spawnSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, input, env: { ...own, GIT_ALLOW_PROTOCOL: 'none', LC_ALL: 'C' }, maxBuffer: 2 ** 31 });
  if (r.error || r.status) throw new Error(`git ${args.find(a => !a.startsWith('-'))}: ${r.error?.message ?? r.stderr.toString().trim()}`);
  return r.stdout;
}
const listed = (cwd: string, args: string[]): string[] => git(cwd, args).toString().split('\0').filter(Boolean);

// Without git nothing says what is private: hidden files stay out, and what installs make.
const NO_GIT = ['.*', `!/${PROJECT_DIR}/`, 'node_modules/', 'venv/', '__pycache__/'];
// The copy's git says over the person's global file: its own name, no hook, no program, no bytes turned.
const OURS = `[user]\n\tname = xp-engine\n\temail = xp-engine@localhost\n[commit]\n\tgpgSign = false\n[tag]\n\tgpgSign = false
[core]\n\thooksPath = /dev/null\n\tfsmonitor = false\n\texcludesFile = /dev/null\n\tattributesFile = /dev/null\n[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n`;
function ownGit(copy: string): void {
  git(copy, ['init', '-q', '--template=', '--object-format=sha1', '.']);
  fs.appendFileSync(join(copy, '.git/config'), OURS);
  fs.writeFileSync(makeFor(join(copy, '.git/info/attributes')), '* -text -ident -filter -working-tree-encoding !diff !merge\n');
}

// The folders no run copies, and the workflows none may run so.
function refuse({ open, flow }: Project): void {
  const home = fs.realpathSync(homedir());
  if (within(open, home)) throw new Error('this folder holds your whole home: open the one the work lies in');
  if (isCopy(open)) throw new Error('this folder is a run\'s own copy: start from the project');
  for (let d = dirname(open); d !== home && d !== dirname(d); d = dirname(d)) if (statOf(join(d, '.git'))) throw new Error(`this folder lies inside a larger project: open ${d}`);
  if (statOf(join(open, RUN_DIR))) throw new Error(`the project has a folder ${RUN_DIR}/ of its own, where a run keeps its files: rename it`);
  if (isAbsolute(flow) && !shipped(flow)) throw new Error(`${flow} lies outside the project: move it to ${WORKFLOWS}/`);
  const shell = shellStep(readSpec(resolve(open, flow)));
  if (shell) throw new Error(`"${shell.name}": its agent has a shell, and no agent has one in a copy: give it "agent": "writer" with "reads" and "writes"`);
}

interface Listing { files: string[]; ignored: string[] }
// The files of a folder git would list, unsaved ones too, and the ignored ones; a folder without git is listed by the copy's.
function listing(dir: string, copy: string): Listing {
  const own = statOf(join(dir, '.git')), at = [`--git-dir=${join(own ? dir : copy, '.git')}`, `--work-tree=${dir}`];
  const how = ['ls-files', '-z', '--exclude-standard', ...(own ? [] : NO_GIT.flatMap(p => ['-x', p]))];
  const files = [...new Set(listed(dir, [...at, ...how, ...(own ? ['-c'] : []), '-o']))], ignored = listed(dir, [...at, ...how, '-o', '-i', '--directory']);
  const isDir = (f: string): boolean => statOf(join(dir, f))?.isDirectory() ?? false;
  // A repository inside, submodule or not, is listed by its own git.
  const inner = files.filter(isDir).map(f => [normalize(f + sep), listing(join(dir, f), copy)] as const);
  const under = (key: keyof Listing): string[] => inner.flatMap(([f, l]) => l[key].map(x => f + x));
  return { files: [...files.filter(f => !isDir(f)), ...under('files')], ignored: [...ignored, ...under('ignored')] };
}

// Where a link of the project points, from its own place in the copy; undefined, it leaves the project.
function linkAt(open: string, file: string, raw: string): string | undefined {
  const from = dirname(join(open, file)), to = resolve(from, raw);
  const end = [to, fs.existsSync(to) ? fs.realpathSync(to) : to].find(e => within(open, e));
  return end && (isAbsolute(raw) || normalize(join(dirname(file), raw)).startsWith('..') ? relative(from, end) || '.' : raw);
}

// One file or link laid with its mode and time, true when it was; one the person deleted is none.
function lay(open: string, file: string, copy: string): boolean {
  const from = join(open, file), s = statOf(from);
  if (!s) return true;
  const target = s.isSymbolicLink() ? linkAt(open, file, fs.readlinkSync(from)) : undefined;
  if (!target && !s.isFile()) return false;
  const to = makeFor(join(copy, file));
  if (target) fs.symlinkSync(target, to); else { fs.copyFileSync(from, to); fs.utimesSync(to, s.atime, s.mtime); }
  return true;
}

// What enters: the project's files as they are, less what a case leaves out, the engine's logs, and the design and cases of any workflow.
function chosen(p: Project, { without = [] }: Before, copy: string): Listing {
  const { files, ignored } = listing(p.open, copy), ours = (f: string): boolean => within(p.flow, f) || within(PROJECT_DIR, f);
  const all = [...files.filter(f => !ours(f)), ...governs(p)];
  const unknown = without.find(w => !all.some(f => within(w, f)));
  if (unknown) throw new Error(`the case leaves out ${unknown}, which is not there`);
  const out = [...without, WORK_DIR, ...all.filter(f => basename(f) === 'workflow.json').flatMap(f => telling(dirname(f)))];
  return { files: all.filter(f => !out.some(w => within(w, f))), ignored };
}

// What the run needs of the files git ignores: the one list, the container's mounts; a folder ends in `/`.
function needed(open: string): string[] {
  const list = join(open, PROJECT_DIR, 'sandbox/mounts');
  const lines = fs.existsSync(list) ? fs.readFileSync(list, 'utf-8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')) : [];
  return lines.map(l => normalize(l).replace(/\/$/, '')).map(m => {
    const s = fs.statSync(join(open, m), { throwIfNoEntry: false });
    if (m.startsWith('..') || isAbsolute(m) || !s) throw new Error(`${PROJECT_DIR}/sandbox/mounts names ${m}, which is not in the project: install it first`);
    return s.isDirectory() ? `${m}/` : m;
  });
}

// The input under its own name, and the brief that points to it.
function layInput(input: string, copy: string): string[] {
  const name = basename(input), brief = join(RUN_BRIEFS, `${basename(name, extname(name))}.md`);
  if (/^[-.]|\p{C}/u.test(name)) throw new Error(`${name}: an input's name starts with no dot or dash: rename it`);
  fs.copyFileSync(input, makeFor(join(copy, RUN_IN, name)));
  fs.writeFileSync(makeFor(join(copy, brief)), `What came in: the file \`${RUN_IN}/${name}\`.\n`);
  return [join(RUN_IN, name), brief];
}

const LARGE = 500;
// The copy filled and its first commit made; what was left out, by name.
function fill(p: Project, copy: string, { kase, input, large }: { kase?: Case; input: string; large: boolean }): string[] {
  const { open } = p, before = kase?.before ?? {}, put = Object.entries(before.with ?? {});
  ownGit(copy);
  const { files, ignored } = chosen(p, before, copy), installed = needed(open);
  const all = [...files, ...installed.flatMap(d => d.endsWith('/') ? walk(open, d) : [d])];
  const size = all.reduce((n, f) => n + (statOf(join(open, f))?.size ?? 0), 0) / 1e6;
  if (size > LARGE && !large) throw new Error(`the project's files are ${Math.round(size)} MB to copy: \`--large\` after the file copies them all the same`);
  // Git names a folder and, where that has an ignore file of its own, what is in it too.
  const left = ignored.filter((f, i) => !installed.includes(f) && !ignored.slice(Math.max(0, i - 50), i).some(d => d.endsWith('/') && f.startsWith(d)));
  left.push(...all.filter(f => !lay(open, f, copy)).map(f => `${f} (a link out of the project)`));
  for (const [f, from] of put) fs.copyFileSync(place(p, from), makeFor(join(copy, f)));
  fs.writeFileSync(join(copy, '.git/info/exclude'), [...installed.map(d => `/${d.replace(/[\\*?[\] ]/g, '\\$&')}`), ...(statOf(join(open, '.git')) ? [] : NO_GIT.slice(2)), ''].join('\n'));
  const own = [...files, ...put.map(([f]) => f), ...layInput(input, copy)].filter(f => statOf(join(copy, f)));
  git(copy, ['--literal-pathspecs', 'add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], own.join('\0'));
  git(copy, ['commit', '-q', '-m', 'start']);
  return left;
}

// A case's file: the workflow's own, else the project's.
const standing = ({ open, flow }: Project, f: string): string | undefined => [resolve(open, flow, f), join(open, f)].find(p => fs.existsSync(p));
function place(p: Project, f: string): string {
  const at = standing(p, f);
  if (!at) throw new Error(`${f} is not there`);
  return at;
}
// The past case of this name, or whose input this file is: started by its file it would see its answer.
function caseOf(p: Project, what: string): Case | undefined {
  const file = resolve(p.open, p.flow, 'cases.json');
  const { cases = [] } = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) as { cases?: Case[] } : {};
  return cases.find(c => c.name === what) ?? cases.find(c => c.input && standing(p, c.input) === resolve(p.open, what));
}

const WEEK = 7 * 24 * 3600 * 1000;
// A run is finished when the step that moved its brief away landed: one that failed after it did not.
const unfinished = (copy: string): boolean => fs.existsSync(join(copy, RUN_DIR)) && git(copy, ['ls-tree', '-r', '--name-only', 'HEAD', '--', RUN_BRIEFS]).length > 0;
// This project's runs not finished, as lines; its finished ones older than a week gone, with what a killed start left of any.
function earlier(open: string): string[] {
  const out: string[] = [];
  for (const run of fs.readdirSync(runsDir()).map(d => join(runsDir(), d))) {
    const copy = join(run, basename(open)), file = recordOf(copy), made = fs.existsSync(file);
    const record = made ? JSON.parse(fs.readFileSync(file, 'utf-8')) as Run : undefined;
    if (made && record?.open !== open) continue;
    if (record && unfinished(copy)) out.push(`not finished, can go on: ${copy} (${basename(record.flow)} on ${record.input})`);
    else if (Date.now() - fs.statSync(made ? file : run).mtimeMs > WEEK) for (const d of [run, scratchPath(copy)]) removeTree(d);
  }
  return out;
}

// `start <file or case> [--large]`: the copy's path alone, its notes (what was left out, which runs stopped) on stderr; without a file only those, as the answer.
export function start(p: Project, [what, flag]: string[]): string {
  const stopped = earlier(p.open);
  if (!what) return `${stopped.join('\n') || 'every run of this project is finished'}\n`;
  refuse(p);
  const kase = caseOf(p, what);
  const input = kase ? place(p, kase.input) : resolve(p.open, what);
  if (!fs.statSync(input, { throwIfNoEntry: false })?.isFile()) throw new Error(`${what} is no file and no case of this workflow`);
  const run = fs.mkdtempSync(join(runsDir(), `${basename(p.open)}-`)), copy = join(run, basename(p.open));
  try {
    fs.mkdirSync(copy);
    const left = fill(p, copy, { kase, input, large: flag === '--large' });
    accepted(p, copy);
    const record: Run = { ...p, input: basename(input), past: kase?.name, start: git(copy, ['rev-parse', 'HEAD']).toString().trim() };
    fs.writeFileSync(recordOf(copy), JSON.stringify(record));
    const some = left.length ? [`left out: ${left.slice(0, 20).join(', ')}${left.length > 20 ? ` and ${left.length - 20} more` : ''}`] : [];
    const news = boxNews(sandboxSwitch(readSpec(resolve(p.open, p.flow)).sandbox, stockSandbox(ENGINE_ROOT), copy));
    const past = kase ? [`plays the past case "${kase.name}" again, its own answer left out: there will be nothing to take`] : [];
    const notes = [...past, ...some, ...news, ...stopped];
    if (notes.length) process.stderr.write(`${notes.join('\n')}\n`);
    return `${copy}\n`;
  } catch (e) { removeTree(run); throw e; }
}

// A copy of this project by its path, with its record.
function runOf({ open }: Project, what = ''): { copy: string; run: Run } {
  const copy = resolve(open, what);
  if (!isCopy(copy)) throw new Error(`${what || 'nothing named'}: no run's copy is there`);
  const run = JSON.parse(fs.readFileSync(recordOf(copy), 'utf-8')) as Run;
  if (run.open !== open) throw new Error(`this copy is of ${run.open}`);
  return { copy, run };
}

// The run's files gone, its history kept: git's and the engine's.
export function drop(p: Project, [what]: string[]): string {
  const { copy } = runOf(p, what);
  // A box a killed check or doctor left behind goes with the copy.
  if (sandboxUp(copy)) stopSandbox(copy);
  for (const f of fs.readdirSync(copy).filter(f => !['.git', WORK_DIR].includes(f))) removeTree(join(copy, f));
  return '';
}

const NONE = /^0+$/;
// What stands at a path of the project now, as git names bytes; a word where it is no plain file reached through plain folders.
function standsAt(open: string, file: string): string {
  const parts = file.split('/');
  if (parts.some((_, i) => statOf(join(open, ...parts.slice(0, i + 1)))?.isSymbolicLink())) return 'a link';
  const s = statOf(join(open, file));
  if (!s) return '0'.repeat(40);
  if (!s.isFile()) return 'no plain file';
  const bytes = fs.readFileSync(join(open, file));
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

interface Change { was: string; mode: string; old: string; sha: string; file: string }
// Why a change of the run cannot be laid, undefined when it can; one laid before already stands as the run left it.
function unlaid(open: string, { mode, old, sha, file }: Change): string | undefined {
  const now = standsAt(open, file);
  if (/link|plain/.test(now)) return `${file} (${now})`;
  if (mode === '120000') return `${file} (the run made a link)`;
  return [old, sha].includes(now) ? undefined : `${file} (changed meanwhile)`;
}

// A file whole or not at all; one there keeps its mode, but for a right to run the run gave or took.
function write(to: string, bytes: Buffer, { mode, was }: Change): void {
  const half = join(dirname(makeFor(to)), `.half-${process.pid}`), had = statOf(to)?.mode, runs = mode === '100755';
  try {
    fs.writeFileSync(half, bytes, { flag: 'wx', mode: runs ? 0o777 : 0o666 });
    if (had) fs.chmodSync(half, mode === was ? had : runs ? had | ((had & 0o444) >> 2) : had & ~0o111);
    fs.renameSync(half, to);
  } catch (e) { fs.rmSync(half, { force: true }); throw e; }
}

// `take <copy>`: what the run changed laid into the project, all or none, a line each; the person commits. The copy stays whole, so the paths the run named still lead somewhere, and goes with the week.
export function take(p: Project, [what]: string[]): string {
  const { copy, run } = runOf(p, what), { open } = p;
  if (run.past) throw new Error(`this run played the past case "${run.past}" again: there is nothing to take`);
  if (unfinished(copy)) throw new Error(`this run is not finished: let it go on in ${copy}, or drop it`);
  const rows = listed(copy, ['diff-tree', '-r', '-z', '--no-renames', run.start, 'HEAD']);
  const all = rows.flatMap((r, i) => { const [was, mode, old, sha] = r.slice(1).split(' '); return i % 2 ? [] : [{ was, mode, old, sha, file: rows[i + 1] }]; });
  const ours = all.filter(({ file }) => ![WORK_DIR, RUN_DIR, PROJECT_DIR, run.flow].some(d => within(d, file)));
  const no = ours.map(c => unlaid(open, c)).filter(Boolean);
  if (no.length) throw new Error(`nothing was laid, as these are not as the run found them: ${no.join(', ')}. The run's files are in ${copy}`);
  for (const c of ours) if (NONE.test(c.sha)) fs.rmSync(join(open, c.file), { force: true }); else write(join(open, c.file), git(copy, ['cat-file', 'blob', c.sha]), c);
  return ours.map(c => `${NONE.test(c.sha) ? 'deleted' : NONE.test(c.old) ? 'new' : 'changed'} ${c.file}\n`).join('');
}
