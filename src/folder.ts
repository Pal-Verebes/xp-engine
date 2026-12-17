// A workflow folder as a Workflow: workflow.json's steps, prompts/ for the agents, commands for everything else, run in the project with gates/ first on PATH; exit 0 passes, the output is the failure text.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { handedBrief, read, setBack, standsAs, treeId } from './artifacts.js';
import { git, gitList } from './commit.js';
import { NOTHING_BACK, putBack } from './gate.js';
import { withoutLogin } from './harness.js';
import { isCopy, promptDir, RUN_BRIEFS, RUN_IN } from './scratch.js';
import { bringBack, folderTree, handOut, layTree, mirror, type Traced } from './workspace.js';
import { posixPath, shell, shQuote, withPath } from './os.js';
import { subjects } from './router.js';
import { boxed, BoxDown, ENGINE_ROOT, mustStart, projectRun, SANDBOX_DOWN, sandboxSwitch } from './sandbox.js';
import { briefName, gateOf, subjectOf, type Check, type Sandbox, type Step, type Workflow } from './workflow.js';

export interface FolderStep { name: string; prompt?: string; gate?: string; parts?: FolderStep[]; model?: string; escalation?: string; fallback?: string; context?: string; skip?: string; harness?: string; agent?: string; reads?: string[]; writes?: string[] }
export interface FolderSpec { name: string; briefs: string; doctor?: string; sandbox?: false; steps: FolderStep[] }
// The agent every prompt step dispatches, the sandbox the folder's agents work in unless it says "sandbox": false, and the checkout a drive runs in.
export interface FolderOptions { agent: string; stock?: Sandbox; checkout?: string }

interface Ran { code: number; stdout: string; stderr: string }
// `moves`: where this command may move the brief, to another name in its folder or anywhere the engine commits; absent, nowhere.
interface At { cwd: string; brief?: string; moves?: 'folder' | 'tree' }
type Role = 'gate' | 'fallback';
type Sh = (cmd: string, at: At, role?: Role) => Ran;

// workflow.json parsed, with its three required fields; anything else is the folder check's.
export function readSpec(dir: string): FolderSpec {
  const file = join(dir, 'workflow.json');
  let spec: Partial<FolderSpec>;
  try { spec = JSON.parse(readFileSync(file, 'utf-8')) as Partial<FolderSpec>; } catch (e) { throw new Error(`${file}: ${(e as Error).message}`); }
  if (typeof spec.name !== 'string' || typeof spec.briefs !== 'string' || !Array.isArray(spec.steps)) throw new Error(`${file}: needs "name", "briefs" and "steps"`);
  try { sandboxSwitch(spec.sandbox, undefined); } catch (e) { throw new Error(`${file}: ${(e as Error).message}`); }
  return spec as FolderSpec;
}

// One command in the project: the folder's gates/ first on PATH, the brief in the environment; in the box when the workflow has one.
const shIn = (dir: string, w: () => Workflow): Sh => (cmd, at, role) => {
  const vars = { BRIEF: at.brief ?? '', BRIEF_NAME: at.brief ? briefName(at.brief) : '' };
  if (w().sandbox?.(at.cwd)) return boxSh(w(), at.cwd, `export BRIEF=${shQuote([vars.BRIEF])} BRIEF_NAME=${shQuote([vars.BRIEF_NAME])} PATH=${shQuote([`${join(dir, 'gates')}:${join(ENGINE_ROOT, 'bin')}`])}:"$PATH"\n${cmd}`, role);
  const r = spawnSync(cmd, { cwd: at.cwd, shell: shell(), encoding: 'utf-8', maxBuffer: Infinity, env: { ...withPath(withoutLogin(), join(dir, 'gates')), ...vars } });
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};

// The brief before a command, and whether its words outlived it: where they were, or moved whole to where this command may move them.
function heldBrief({ cwd, brief, moves }: At & { brief: string }): { text: string; kept: () => boolean } {
  const text = read(brief);
  const blob = moves === 'tree' ? git(cwd, ['hash-object', '--', relative(cwd, brief)]) : '';
  const moved = (): boolean => moves === 'tree' ? gitList(cwd, ['ls-tree', '-r', treeId(cwd)]).some(e => e.split(/\s/)[2] === blob) : briefsIn(dirname(brief)).some(f => standsAs(cwd, f, text));
  return { text, kept: () => standsAs(cwd, brief, text) || (moves !== undefined && !existsSync(brief) && moved()) };
}

// A step's command on a checkout it lands in, and what the code it ran may not write: what governs the run (a gate's own check; the next gate's put-back sees any other command's) and the brief's words, put back as they were and failing the command.
const guarded = (sh: Sh, w: () => Workflow): Sh => (cmd, at, role) => {
  const { cwd, brief } = at;
  const held = brief && existsSync(brief) ? heldBrief({ ...at, brief }) : undefined;
  const r = sh(cmd, at, role);
  const { back, added } = role === 'gate' ? putBack(w(), cwd) : NOTHING_BACK;
  const over = [...back, ...added];
  // A last step that fails after it moved the brief is not done: the brief waits where it was.
  if (r.code && brief && held && at.moves === 'tree' && !existsSync(brief)) { setBack(cwd, brief, held.text); handOut(w(), cwd, true); }
  const lost = brief && held && !held.kept();
  if (lost) {
    setBack(cwd, brief, held.text);
    handOut(w(), cwd, true);
    over.push(posixPath(relative(cwd, brief)));
  }
  return over.length ? { ...r, code: r.code || 1, stderr: `${over.join(', ')} written by the code this command ran: no step changes it; a changed one is set back, an added one is yours to remove${lost ? '; the brief is only ever moved whole: renamed in its folder by a step without an agent, anywhere git keeps it by the last step' : ''}\n${r.stderr}` } : r;
};

// The command in the box, what it writes brought back to where the engine commits from. Its workspace: for a gate the engine made it the work; a fallback's is the checkout alone; any other's the checkout with what the agents left, their refused work left to the next bring-back.
function boxSh(w: Workflow, cwd: string, command: string, role?: Role): Ran {
  if (!boxed(cwd)) throw new BoxDown(SANDBOX_DOWN);
  const refused = !role && bringBack(w, cwd).length > 0;
  if (role !== 'gate') handOut(w, cwd, !role);
  const link = role === 'gate' ? [] : mirror(w, cwd);
  if (link.length) return { code: 1, stdout: '', stderr: link.map(c => c.message).join('\n') };
  // A home made for this command and removed after it: the box's own holds what its agents configured.
  const r = projectRun(cwd, `HOME=$(mktemp -d) || exit 1; export HOME\n(\n${command}\n)\ncode=$?; chmod -R u+rwX "$HOME"; rm -rf "$HOME"; exit $code`);
  const back = refused ? [] : bringBack(w, cwd, true);
  return { code: r.code || back.length, stdout: r.stdout ?? '', stderr: `${r.stderr}${back.map(c => c.message).join('\n')}` };
}

const outputOf = (r: Ran): string => `${r.stdout}${r.stderr}`.trim() || `exit ${r.code}`;
const verdict = (id: string, r: Ran): Check => ({ id, status: r.code === 0 ? 'PASS' : 'FAIL', message: r.code === 0 ? '' : outputOf(r) });

// A gate command's verdict; one that cannot start (a name the shell finds nowhere, gates/ included) halts the step, never a FAIL to retry.
const gateRun = (sh: Sh, id: string, cmd: string, at: At): Check => {
  const r = sh(cmd, at, 'gate');
  mustStart(cmd, r, name => sh(`command -v '${name}'`, at, 'gate').code === 0, boxed(at.cwd));
  return verdict(id, r);
};

// A command that must succeed; its stdout is what it computed, a failure throws its output.
function must(sh: Sh, cmd: string, at: At, role?: Role): string {
  const r = sh(cmd, at, role);
  if (r.code !== 0) throw new Error(`${cmd}: ${outputOf(r)}`);
  return r.stdout;
}

// The agent's task: the prompt file, the context command's output, the brief's path.
const taskOf = (dir: string, sh: Sh, s: FolderStep, at: At): string =>
  `${readFileSync(join(dir, s.prompt as string), 'utf-8')}${s.context ? `\n${must(sh, s.context, at)}` : ''}\n\nThe brief: ${at.brief}\n`;

// A step whose agent is the plugin's writer, the caller's agent's sibling: behind the fence its paths make, on Claude Code, whose hook holds it.
const WRITER = 'writer';
function writerOf(s: FolderStep, agent: string): Pick<Step, 'agent' | 'fence'> {
  if (s.agent !== WRITER || s.prompt === undefined || !Array.isArray(s.reads) || !Array.isArray(s.writes) || s.harness) throw new Error(`"${s.name}": "agent" is "${WRITER}", with "prompt", "reads" and "writes" (lists of paths) and no "harness", or left out`);
  return { agent: agent.replace(/[^:]*$/, WRITER), fence: { reads: s.reads, writes: s.writes } };
}

// One step or part: each command field becomes the library's function of the same name. The brief is a gate-only step's to rename, and the `last` one's to move, its parts' too.
const stepOf = (dir: string, sh: Sh, agent: string, last: boolean) => (s: FolderStep): Step => {
  const at = (cwd: string, brief: string): At => ({ cwd, brief, moves: last ? 'tree' : s.prompt === undefined ? 'folder' : undefined });
  return {
    name: s.name, model: s.model, escalation: s.escalation,
    ...(s.prompt !== undefined ? { agent, harness: s.harness, context: (cwd: string, brief: string) => taskOf(dir, sh, s, at(cwd, brief)) } : {}),
    ...(s.agent !== undefined ? writerOf(s, agent) : {}),
    ...(s.gate !== undefined ? { gate: (cwd: string, brief: string) => gateOf([gateRun(sh, s.name, s.gate as string, at(cwd, brief))]) } : {}),
    ...(s.fallback !== undefined ? { fallback: (cwd: string, brief: string) => { must(sh, s.fallback as string, at(cwd, brief), 'fallback'); } } : {}),
    ...(s.skip !== undefined ? { skip: (cwd: string, brief: string) => sh(s.skip as string, at(cwd, brief)).code === 0 } : {}),
    ...(s.parts ? { parts: s.parts.map(stepOf(dir, sh, agent, last)) } : {}),
  };
};

// The briefs of a directory, each a `.md`, by name: the first is the active one; none, or no directory, is nothing to do.
function briefsIn(dir: string): string[] {
  try { return readdirSync(dir).filter(n => n.endsWith('.md')).sort().map(n => join(dir, n)); } catch { return []; }
}

// A tree laid once, under its id, beside the prompts: the box reads it at this path and no agent there writes it. `lay` fills a fresh folder and names what to keep of it.
function laidOnce(checkout: string, tree: string, lay: (tmp: string) => string): string {
  const copy = join(promptDir(checkout), 'folders', tree);
  if (existsSync(copy)) return copy;
  mkdirSync(dirname(copy), { recursive: true });
  const tmp = mkdtempSync(`${copy}-`);
  // Another process may have laid it first: its copy is the same tree.
  try { renameSync(lay(tmp), copy); } catch (e) { if (!existsSync(copy)) throw e; }
  rmSync(tmp, { recursive: true, force: true });
  return copy;
}

// A folder inside the checkout: read from HEAD's copy when HEAD has it (`held`), and listed as no step's to change.
function governed(dir: string, checkout: string): { dir: string; listed: string[]; held?: boolean } {
  const rel = relative(checkout, dir);
  if (rel.startsWith('..') || isAbsolute(rel)) return { dir, listed: [] };
  if (!rel) throw new Error(`${dir}: a workflow folder cannot be the project it runs on: keep it in a folder of its own`);
  const path = posixPath(rel);
  const tree = gitList(checkout, ['ls-tree', '-d', 'HEAD', '--', path])[0]?.split(/\s/)[2];
  if (!tree) return { dir, listed: [rel] };
  return { dir: laidOnce(checkout, tree, tmp => { layTree(checkout, 'HEAD', tmp, [path]); return join(tmp, rel); }), listed: [rel], held: true };
}

// Where the folder is read: HEAD's copy, else the folder as it stands, with the sandbox on a copy of that, as the box sees no other path.
function readFrom(folder: string, { checkout, stock }: FolderOptions): { dir: string; listed: string[] } {
  if (!checkout) return { dir: folder, listed: [] };
  const { dir, listed, held } = governed(folder, checkout);
  if (held || !sandboxSwitch(readSpec(dir).sandbox, stock, checkout)) return { dir, listed };
  const tree = folderTree(checkout, dir);
  return { dir: laidOnce(checkout, tree, tmp => { layTree(checkout, tree, tmp, [':/']); return tmp; }), listed };
}

// This brief's landed commits and the one before them: what git in the box shows.
function depthOf(w: Workflow, cwd: string): number {
  const brief = handedBrief(w, cwd);
  return brief ? subjects(cwd).findLastIndex(s => s.startsWith(subjectOf(w, brief, ''))) + 2 : 1;
}

// In a run's own copy the box is the engine's: it holds the commands alone, the agents, none with a shell, work outside it.
const boxOf = (box: Sandbox | undefined, cwd: string): Sandbox | undefined => box && isCopy(cwd) ? { ...box, outside: true } : box;
// The first step or part whose agent has a shell: no copy runs it.
export const shellStep = (spec: FolderSpec): FolderStep | undefined => spec.steps.flatMap(s => [s, ...s.parts ?? []]).find(s => s.prompt !== undefined && s.agent === undefined);

export function folderWorkflow(folder: string, opts: FolderOptions): Workflow {
  const { dir, listed: own } = readFrom(resolve(folder), opts);
  const listed = opts.checkout && isCopy(opts.checkout) ? [...own, RUN_IN] : own;
  const spec = readSpec(dir);
  const sh = shIn(dir, () => w);
  const w: Traced = {
    name: spec.name,
    // In a run's own copy the brief lies where `start` laid it, whatever the folder names.
    brief: cwd => briefsIn(join(cwd, isCopy(cwd) ? RUN_BRIEFS : spec.briefs))[0] ?? null,
    ...(listed.length ? { dontChangeEver: () => listed } : {}),
    ...(spec.doctor !== undefined ? { doctor: (cwd: string) => [verdict('doctor', sh(spec.doctor as string, { cwd }))] } : {}),
    ...(opts.stock ? { sandbox: (cwd: string) => boxOf(sandboxSwitch(spec.sandbox, opts.stock, cwd), cwd), history: (cwd: string) => depthOf(w, cwd) } : {}),
    // `check` names no checkout: it lands nothing, and what it finds there may be a person's draft.
    steps: spec.steps.map(s => stepOf(dir, opts.checkout ? guarded(sh, () => w) : sh, opts.agent, s === spec.steps.at(-1))(s)),
  };
  return w;
}
