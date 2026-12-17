// Units: a step is one unit, or parts handed out together and landed as one commit, each counted by its label (`<step>`, or `<step>/<part>`).
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { artifactChecks, clearHandout, handedBrief, handoutOf, headOf, pendingHandout, recordHandout, treeId, type Dispatch, type Handout } from './artifacts.js';
import { endRun, pidOf } from './background.js';
import { commitAll, hideOwn } from './commit.js';
import { failText, fromNow, keepUsage, modelFor, NOTHING_BACK, putBack, recordUsage, runGate, WAY_BACK, type PutBack } from './gate.js';
import { appendRow, checksTag, consecutiveFails, FALLBACK, fallbackDue, haltedLast, lastFailure, parseRow, rows, treeTag } from './history.js';
import { writePrompt } from './prompt.js';
import { unfenced } from './fence.js';
import { alive, fileOf, pinnedOf, promptPath, scratchDir } from './scratch.js';
import type { Dispatched, StepResult } from './step.js';
import { briefName, check, gateOf, outsideOf, subjectOf, type Gate, type Step, type Workflow } from './workflow.js';
import { BOX_LACKS, BoxDown, clearTranscripts, isBoxDown, sandboxUp, SANDBOX_DOWN, sweep } from './sandbox.js';
import { bringBack, dropUntaken, handOut, leftTree } from './workspace.js';

export const labelOf = (step: Step, part: Step): string => `${step.name}/${part.name}`;

// The step itself or one of its parts, by label.
export const unitOf = (step: Step, label: string): Step | undefined =>
  label === step.name ? step : step.parts?.find(p => labelOf(step, p) === label);

// The step or part a label names in the workflow.
export const findUnit = (w: Workflow, label: string): Step | undefined =>
  w.steps.map(s => unitOf(s, label)).find(u => u !== undefined);

// Starts a unit's gate where verify or the Stop hook will find its verdict: in-process under `drive`, detached under the CLI.
export type StartPart = (cwd: string, label: string) => Promise<void>;

const verdictFile = (cwd: string, label: string): string => join(scratchDir(cwd), `part-${fileOf(label)}.json`);
export const partPidFile = (cwd: string, label: string): string => join(scratchDir(cwd), `part-${fileOf(label)}.pid`);
export const partOutFile = (cwd: string, label: string): string => join(scratchDir(cwd), `part-${fileOf(label)}.out`);
// Set when the Stop hook stopped waiting on the run: the agent has control again, so the workspace is no longer the gate's alone.
const outlivedFile = (cwd: string, label: string): string => join(scratchDir(cwd), `part-${fileOf(label)}.outlived`);

// One unit's gate run, a deterministic part's or the Stop hook's: its verdict written for the reader; an unknown label or no brief is a FAIL verdict.
export async function runPart(w: Workflow, cwd: string, label: string): Promise<void> {
  const unit = findUnit(w, label);
  const brief = handedBrief(w, cwd);
  // A declared sandbox that is down judges nothing, and is the world's: the agent's code never runs on the host; up, what an agent left running is gone first.
  const down = w.sandbox?.(cwd) && !sandboxUp(cwd) ? SANDBOX_DOWN : unheld(w, cwd, label);
  if (down) { writeFileSync(verdictFile(cwd, label), JSON.stringify({ pass: false, checks: [], down })); return; }
  sweep(w, cwd);
  rmSync(outlivedFile(cwd, label), { force: true });
  const back = bringBack(w, cwd);
  // A unit alone in the workspace has its gate's box writes judged, unless the hook stopped waiting meanwhile; beside other runs no write is the gate's for sure.
  const alone = lone(w, cwd, label);
  const put = back.length ? NOTHING_BACK : putBack(w, cwd);
  const kept = alone ? { ...put, box: () => existsSync(outlivedFile(cwd, label)) ? undefined : put.box?.() } : { ...put, box: undefined };
  const before = treeId(cwd);
  // A box that could not start is a verdict of its own: the Stop hook lets the agent end on it, the driver's verify halts.
  const judge = (): Promise<Verdict> => runGate(cwd, brief as string, unit as Step, kept).catch((e: unknown) => { if (isBoxDown(e)) return { pass: false, checks: [], down: e.message, rows: e.rows }; throw e; });
  const gate = back.length ? gateOf(back) : unit && brief ? await judge() : gateOf([{ id: 'part', status: 'FAIL', message: `no unit ${label}` }]);
  // The gate's own writes merged into the workspace like a retry's, so a later bring-back keeps them; set back only when this unit is the hand-out's only one.
  const settled = !back.length && alone;
  handOut(w, cwd, true, settled);
  // No tree when the tree changed during the gate, or when a settle followed a run the hook stopped waiting on (it wipes the agent's edits the gate may have judged).
  const tree = treeId(cwd) === before && !(settled && existsSync(outlivedFile(cwd, label))) ? before : undefined;
  writeFileSync(verdictFile(cwd, label), JSON.stringify({ ...gate, tree }));
}

// A fenced unit whose agent worked with no hook at its fence, a box its agents work in aside, which is a wall of its own: nothing it left is judged.
export const unheld = (w: Workflow, cwd: string, label: string): string | undefined =>
  findUnit(w, label)?.fence && (!w.sandbox?.(cwd) || outsideOf(w, cwd)) && unfenced(promptPath(cwd, label))
    ? `${label}: its agent worked without the lock on its files, or it never started, so nothing it wrote is accepted: run it again; if it says so again, update Claude Code (2.1.295 or later), keep this plugin's hooks on and start anew` : undefined;

// The pending hand-out is this unit alone: one dispatched agent, no deterministic part started beside it.
const lone = (w: Workflow, cwd: string, label: string): boolean => {
  const p = handoutOf(w, cwd);
  return !!p && !p.started.length && p.dispatched.length === 1 && p.dispatched[0].label === label;
};

export const inProcess = (w: Workflow): StartPart => (cwd, label) => runPart(w, cwd, label);

// A verdict with the tree id its run judged, absent when the tree changed during the run; `down`, the halt's words (`rows`, the red rows in them), when its box could not start.
export type Verdict = Gate & { tree?: string; down?: string; rows?: string[] };

// A verdict once its process ended, dropped unless kept; none written is a FAIL with the last 2000 characters of its output.
async function verdictOf(cwd: string, label: string, keep = false): Promise<Verdict> {
  const pidFile = partPidFile(cwd, label);
  while (alive(pidOf(pidFile))) await new Promise(r => setTimeout(r, 100));
  const out = existsSync(partOutFile(cwd, label)) ? readFileSync(partOutFile(cwd, label), 'utf-8').trim().slice(-2000) : '';
  const file = verdictFile(cwd, label);
  const gate: Verdict = existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) as Verdict
    : gateOf([{ id: 'part', status: 'FAIL', message: `${label} ended without a verdict${out ? `: ${out}` : ''}` }]);
  for (const f of keep ? [pidFile, partOutFile(cwd, label)] : [file, pidFile, partOutFile(cwd, label)]) rmSync(f, { force: true });
  return gate;
}

// A verdict reused: a PASS of the tree as it is now; a FAIL is judged again (a crash may not come back).
const reusable = (v: Verdict | undefined, tree: string): boolean => v?.pass === true && v.tree === tree;

// The hook's verdict a verify takes: its PASS of this tree, or its halt on a command that could not start, thrown as the gate threw it; none of any other, judged again.
const standing = (v: Verdict, tree: string): Verdict | undefined => {
  if (v.down?.startsWith(`${BOX_LACKS}: `)) throw new BoxDown(v.down.slice(BOX_LACKS.length + 2), BOX_LACKS, v.rows);
  return reusable(v, tree) ? v : undefined;
};

// A unit's verdict on disk when it can be reused.
const judgedNow = (cwd: string, label: string): Verdict | undefined => {
  const file = verdictFile(cwd, label);
  const verdict = existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) as Verdict : undefined;
  return reusable(verdict, treeId(cwd)) ? verdict : undefined;
};

// The Stop hook's gate: the unit's run, started (the last stop's verdict dropped first) unless one is running or its PASS judged this tree, waited on up to waitMs; undefined while it still runs. `last`: a relay's poll after which its agent may get control back.
export async function trackedGate(cwd: string, label: string, start: StartPart, { waitMs, last }: { waitMs: number; last?: boolean }): Promise<Verdict | undefined> {
  const pidFile = partPidFile(cwd, label);
  if (!existsSync(pidFile) && !judgedNow(cwd, label)) { rmSync(verdictFile(cwd, label), { force: true }); await start(cwd, label); }
  for (const end = Date.now() + waitMs; alive(pidOf(pidFile)) && Date.now() < end;) await new Promise(r => setTimeout(r, 100));
  if (!alive(pidOf(pidFile))) return verdictOf(cwd, label, true);
  // The hook stops waiting: its own wait ran out, or the in-box client says this poll is one of its last.
  if (waitMs > 0 || last) writeFileSync(outlivedFile(cwd, label), '');
  return undefined;
}

// The step's hand-out for this brief (any, when an older engine's names none): a person who removed a halted brief left the next one nothing.
const priorOf = (w: Workflow, cwd: string, step: Step, brief: string): Handout | undefined => {
  const prior = handoutOf(w, cwd);
  return prior?.step === step.name && (!prior.brief || resolve(cwd, prior.brief.path) === brief) ? prior : undefined;
};

// A step this workflow handed out is an agent step until it lands, at any HEAD: its skip is asked only before.
export const handedOut = (w: Workflow, cwd: string, step: Step, brief: string): boolean => priorOf(w, cwd, step, brief) !== undefined;

// No dispatch: no agent, or an agent part whose skip says nothing to do (run as a deterministic part) while its step is not handed out.
const isDeterministic = (cwd: string, brief: string, part: Step, out: boolean): boolean => !part.agent || (!out && Boolean(part.skip?.(cwd, brief)));

// The units of a step: its parts by `<step>/<part>`, or the step itself by its name; one machine hands out, verifies and heals both.
export const unitsOf = (step: Step): { unit: Step; label: string }[] =>
  step.parts ? step.parts.map(p => ({ unit: p, label: labelOf(step, p) })) : [{ unit: step, label: step.name }];

// A retry: this step handed out before at this HEAD, its passed labels carried; a new step or a moved HEAD starts empty.
const retryOf = (w: Workflow, cwd: string, step: Step, brief: string): { retry: boolean; passed: string[] } => {
  const prior = priorOf(w, cwd, step, brief);
  return prior?.head === headOf(cwd) ? { retry: true, passed: [...prior.passed] } : { retry: false, passed: [] };
};

// This brief's units whose agents had ended when a command that could not start halted their verify, at any HEAD (the cure may be a commit), a session's red doctor since or not; none once handed out again.
const unjudgedOf = (w: Workflow, cwd: string, brief: string, step: Step): string[] => {
  const prior = priorOf(w, cwd, step, brief);
  const last = rows(cwd).map(parseRow).findLast(p => !p?.detail.startsWith('doctor FAIL: '));
  return prior && !prior.tree && last?.detail.startsWith(`${BOX_LACKS}: `) ? [...prior.passed, ...prior.dispatched.map(d => d.label)] : [];
};

// The unit's gate on the checkout's tree: in a sandbox the workspace is made it first, the gate runs inside.
async function gatedHere(w: Workflow, cwd: string, brief: string, unit: Step): Promise<Gate> {
  sweep(w, cwd);
  handOut(w, cwd);
  return runGate(cwd, brief, unit, putBack(w, cwd));
}

// Tier three: the unit's fallback, gated without the artifacts check (a sibling's PASS row is no tampering); none or failing halts the step.
async function heal(w: Workflow, cwd: string, unit: Step, label: string): Promise<string | null> {
  const brief = handedBrief(w, cwd) as string;
  const last = lastFailure(cwd, label) ?? '';
  if (!unit.fallback) return `${label} spent its tries and has no fallback; last: ${last}`;
  try {
    await unit.fallback(cwd, brief);
  } catch (error) {
    // Flat as its history row: a command's output is many lines.
    const said = `fallback: ${String((error as Error).message ?? error).replace(/\s*\n\s*/g, ' | ')}`;
    appendRow(cwd, label, 'FAIL', said);
    // The agents' last failure kept beside the fallback's: it names the cause.
    return `${label} spent its tries and its fallback failed too; last: ${last}; ${said}`;
  }
  // The fallback wrote the checkout.
  const gate = await gatedHere(w, cwd, brief, unit);
  appendRow(cwd, label, gate.pass ? 'PASS' : 'FAIL', gate.pass ? FALLBACK : failText(gate) + checksTag(gate));
  return gate.pass ? null : `${label} spent its tries and its fallback failed too; last: ${last}; fallback: ${failText(gate)}`;
}

// The step line: a step's parts each with their dispatch; a plain step's one dispatch, flat.
function handed(step: Step, parts: Dispatched[]): StepResult {
  const { part, ...flat } = parts[0];
  return step.parts ? { step: step.name, parts } : { step: step.name, ...flat };
}

// Hand out: every open agent unit gets its prompt, every open deterministic part starts; nothing to dispatch is verified at once.
export async function handOutUnits(w: Workflow, cwd: string, step: Step, start: StartPart): Promise<StepResult | 'verify'> {
  const brief = handedBrief(w, cwd) as string;
  // A hand-out over a pending one keeps its agent's work, brought back first as a verify would, and its agents' usage, which the record drops.
  keepUsage(w, cwd, brief);
  bringBack(w, cwd);
  const { retry, passed } = retryOf(w, cwd, step, brief);
  const unjudged = unjudgedOf(w, cwd, brief, step);
  // After a halt the checkout is a person's: the gate is read first, a pass lands the unit without an agent, a red one is told to the next.
  const gateFirst = async (unit: Step, label: string): Promise<Gate | undefined> => !unheld(w, cwd, label) && (unjudged.includes(label) || haltedLast(cwd, label)) ? gatedHere(w, cwd, brief, unit) : undefined;
  const open = unitsOf(step).filter(u => !passed.includes(u.label));
  const out = handedOut(w, cwd, step, brief);
  const alone = open.filter(u => isDeterministic(cwd, brief, u.unit, out));
  const dispatched: Dispatch[] = [];
  const parts: Dispatched[] = [];
  // A halt keeps the units passed so far: a relaunch at this HEAD hands out only the rest.
  const halted = (halt: string): { halt: string } => { if (passed.length) recordHandout(w, cwd, step.name, { brief, dispatched: [], passed }); return { halt }; };
  for (const { unit, label } of open.filter(u => !alone.includes(u))) {
    const first = await gateFirst(unit, label);
    if (first?.pass) {
      appendRow(cwd, label, 'PASS');
      passed.push(label);
      continue;
    }
    if (fallbackDue(cwd, label)) {
      const halt = await heal(w, cwd, unit, label);
      if (halt) return halted(halt + WAY_BACK);
      passed.push(label);
      continue;
    }
    const attempt = consecutiveFails(cwd, label);
    // A run or verdict the last attempt's Stop hook left is not this attempt's: ended, dropped.
    await endRun(cwd, pidOf(partPidFile(cwd, label)));
    await verdictOf(cwd, label);
    let promptFile: string;
    try { promptFile = writePrompt(cwd, brief, { unit, label, attempt, first, keep: [...w.dontChangeEver?.(cwd) ?? [], ...pinnedOf(cwd)], outside: outsideOf(w, cwd) }); } catch (error) { return halted(`${label}: ${String((error as Error).message ?? error)}`); }
    dispatched.push({ label });
    parts.push({ part: unit.name, agent: unit.agent as string, model: modelFor(unit, attempt), attempt, promptFile, ...(unit.harness ? { harness: unit.harness } : {}) });
  }
  if (parts.length) handOut(w, cwd, retry);
  for (const u of alone) if (!alive(pidOf(partPidFile(cwd, u.label)))) await start(cwd, u.label);
  recordHandout(w, cwd, step.name, { brief, dispatched, started: alone.map(u => u.label), passed });
  return parts.length ? handed(step, parts) : 'verify';
}

// Each judged unit's row, its verdict with its usage.
function judgedRows(w: Workflow, cwd: string, brief: string, { judged, worked }: { judged: { label: string; gate: Gate }[]; worked: string }): void {
  for (const j of judged) {
    recordUsage(w, cwd, brief, { label: j.label, pass: j.gate.pass });
    appendRow(cwd, j.label, j.gate.pass ? 'PASS' : 'FAIL', j.gate.pass ? undefined : failText(j.gate) + checksTag(j.gate) + worked);
  }
}

// The carried labels' gates run again on the tree that would land, the red ones returned: a later part may have changed what they passed on.
async function carriedReds(cwd: string, brief: string, step: Step, { labels, put }: { labels: string[]; put: PutBack }): Promise<{ label: string; gate: Gate }[]> {
  const reds = [];
  for (const label of labels) {
    const gate = await runGate(cwd, brief, unitOf(step, label) as Step, put);
    if (!gate.pass) reds.push({ label, gate });
  }
  return reds;
}

// One verify: deterministic verdicts first (a FAIL halts), then the rows; every unit passed, the carried ones judged again, lands the step.
export async function verifyUnits(w: Workflow, cwd: string, brief: string, step: Step): Promise<{ halt: string } | undefined> {
  const pending = pendingHandout(cwd) as Handout;
  hideOwn(cwd);
  const alone = [];
  for (const label of pending.started) alone.push({ label, gate: await verdictOf(cwd, label) });
  const red = alone.find(q => !q.gate.pass);
  if (red) {
    // A deterministic part's box that could not start halts as any step's does: the runtime's words, no FAIL.
    return { halt: red.gate.down || `${red.label} FAIL: ${failText(red.gate)}${WAY_BACK}` };
  }
  // A Stop hook's run of a dispatched unit waited for and read once: one gate at a time, no verdict outlives its attempt.
  const hooked = new Map<string, Verdict>();
  for (const d of pending.dispatched) hooked.set(d.label, await verdictOf(cwd, d.label, true));
  // Artifacts once, then each unit's gate (or the hook's PASS on this tree); rows appended last, else they would read as tampering.
  sweep(w, cwd);
  const back = bringBack(w, cwd);
  const artifacts = [...back, ...artifactChecks(w, cwd)];
  const kept = fromNow(artifacts.length ? NOTHING_BACK : putBack(w, cwd));
  const tree = treeId(cwd);
  const worked = treeTag(leftTree(w, cwd));
  const judged = [];
  for (const d of pending.dispatched) {
    const unit = unitOf(step, d.label) as Step;
    const gate = artifacts.length ? { pass: false, checks: artifacts } : standing(hooked.get(d.label) as Verdict, tree) ?? await runGate(cwd, brief, unit, kept);
    judged.push({ label: d.label, gate });
  }
  const reds = artifacts.length || judged.some(j => !j.gate.pass) ? [] : await carriedReds(cwd, brief, step, { labels: pending.passed, put: kept });
  dropUntaken(w, cwd, back);
  const passed = [...pending.passed.filter(l => !reds.some(r => r.label === l)), ...alone.map(q => q.label), ...judged.filter(j => j.gate.pass).map(j => j.label)];
  const lands = unitsOf(step).every(u => passed.includes(u.label));
  for (const q of alone) appendRow(cwd, q.label, 'PASS');
  judgedRows(w, cwd, brief, { judged: [...judged, ...reds], worked });
  // Recorded before the commit: one that fails leaves every unit passed, and the relaunch judges them again and commits.
  recordHandout(w, cwd, step.name, { brief, dispatched: [], passed });
  if (!lands) return undefined;
  // The box's home cleaned after the rows (the usage rows read its transcripts); a clean that fails is a line, never a halt.
  if (w.sandbox?.(cwd)) clearTranscripts(cwd, `${briefName(brief)}-${step.name}`);
  commitAll(cwd, subjectOf(w, brief, step.name), w);
  clearHandout(cwd);
  return undefined;
}
