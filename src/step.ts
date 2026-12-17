// `step [--verify]`: verify the dispatched step (its units' gates → rows → commit or retry), then hand out the next one; every step is units (parts.ts), a plain agent step one unit under its own name.
import { clearHandout, endHold, handedBrief, handoutOf, movedOf } from './artifacts.js';
import { stepping } from './background.js';
import { commitAll, hideOwn, showOwn } from './commit.js';
import { failText, keepUsage, putBack, runGate } from './gate.js';
import { appendRow, bounded, lastHalt, ROW } from './history.js';
import { handedOut, handOutUnits, inProcess, unheld, verifyUnits, type StartPart } from './parts.js';
import { nextStep, type Next } from './router.js';
import { BoxDown, boxed, ENGINE_ROOT, isBoxDown, sandboxUp, SANDBOX_DOWN, staleBox, staleInputs, startSandbox, stopSandbox, sweep } from './sandbox.js';
import { untouched } from './fence.js';
import { promptPath } from './scratch.js';
import { handOut } from './workspace.js';
import { tokensSpent } from './usage.js';
import { briefName, outsideOf, subjectOf, WORK_DIR, type Step, type Workflow } from './workflow.js';

export interface Dispatched { part: string; agent: string; model?: string; attempt: number; promptFile: string; harness?: string }

export type StepResult =
  | { step: string; agent: string; model?: string; attempt: number; promptFile: string; harness?: string }
  | { step: string; parts: Dispatched[] }
  | { done: true }
  | { halt: string };

// A halt with the red rows its text holds.
interface Halt { halt: string; rows?: string[] }
type Routed = { step: Step } | { done: true } | Halt;

// The step line's bound: a relay copies it character for character.
const LINE = 1500;
// A halt as the step line prints it: a long one's red rows each cut to an equal share, so none hides the next.
function lineOf({ halt, rows = [] }: Halt): string {
  if (halt.length <= LINE) return halt;
  // Beside a long way out the rows keep 800: they and the words before them stand in the cut's head.
  const room = Math.max(800, LINE - 10 - (halt.length - rows.join('').length));
  const short = rows.reduce((text, row) => text.replace(row, () => bounded(row, Math.max(75, room / rows.length - 25))), halt);
  return bounded(short, LINE);
}

const isAgent = (step: Step): boolean => step.agent !== undefined;

// The workflow's red doctor rows, each bounded to its share of the history's row; a throw is its message; null when green or absent.
async function doctorRed(w: Workflow, cwd: string): Promise<string[] | null> {
  if (!w.doctor) return null;
  try {
    const red = (await w.doctor(cwd)).filter(c => c.status === 'FAIL');
    return red.length ? red.map(c => bounded(`${c.id}: ${c.message}`, Math.max(75, (ROW - 20) / red.length - 27))) : null;
  } catch (error) {
    return [String((error as Error).message ?? error)];
  }
}

// Land deterministic and skipped steps in a row until an agent step, done or a halt; the brief is reread after each commit.
async function landDeterministic(w: Workflow, cwd: string, first: string): Promise<{ routed: Routed; brief: string }> {
  let brief = first;
  let next: Next = nextStep(w, cwd, brief);
  while ('step' in next) {
    const { step } = next;
    hideOwn(cwd);
    // A brief's first step waits for a green doctor, asked before its hand-out, never on an agent's work; once it lands the router never offers it again.
    const red = step === w.steps[0] && !handedOut(w, cwd, step, brief) ? await doctorRed(w, cwd) : null;
    if (red) return { routed: { halt: `doctor FAIL: ${red.join('; ')}`, rows: red }, brief };
    if (step.parts || (isAgent(step) && (handedOut(w, cwd, step, brief) ||!step.skip?.(cwd, brief)))) return { routed: { step }, brief };
    // In a sandbox the gate runs the checkout's tree inside: the workspace is made it first.
    sweep(w, cwd);
    handOut(w, cwd);
    const gate = await runGate(cwd, brief, step, putBack(w, cwd));
    if (!gate.pass) return { routed: { halt: `${step.name} FAIL: ${failText(gate)}` }, brief };
    appendRow(cwd, step.name, 'PASS');
    commitAll(cwd, subjectOf(w, brief, step.name), w);
    // A landing outlives no hand-out of this workflow's: one a halt left is its step's no more.
    if (handoutOf(w, cwd)) clearHandout(cwd);
    const again = handedBrief(w, cwd);
    if (!again) return { routed: { done: true }, brief };
    brief = again;
    next = nextStep(w, cwd, brief);
  }
  // A brief still active with every step landed was named before: done is no brief left.
  if ('done' in next) return { routed: { halt: `${briefName(brief)}: every step landed before: name the brief anew` }, brief };
  return { routed: next, brief };
}

// The cap reached: the brief's tokens in the ledger since the last halt at or past the workflow's cap, as the halt; a hand-out already made is still verified, since its tokens are spent.
export function capReached(w: Workflow, cwd: string, brief: string): string | undefined {
  const cap = w.cap?.(cwd);
  if (cap === undefined) return undefined;
  const spent = tokensSpent(cwd, briefName(brief), lastHalt(cwd) ?? '');
  return spent < cap ? undefined : `token cap: ${spent} of ${cap} tokens for ${briefName(brief)} in ${WORK_DIR}/usage.tsv since its last halt: start again for another budget, or raise the cap`;
}

// This workflow's handed-out step, verified by name.
async function verifyPending(w: Workflow, cwd: string, brief: string): Promise<{ halt: string } | undefined> {
  const pending = handoutOf(w, cwd);
  if (!pending) return undefined;
  const step = w.steps.find(s => s.name === pending.step);
  const open = pending.dispatched.filter(d => unheld(w, cwd, d.label));
  // After that halt, handed out afresh only while nothing was written without the lock.
  if (open.length) return pending.tree || !open.every(d => untouched(promptPath(cwd, d.label), cwd)) ? { halt: unheld(w, cwd, open[0].label) as string } : undefined;
  return step ? verifyUnits(w, cwd, brief, step) : undefined;
}

// Why nothing can run: HEAD moved under a hand-out, no brief, or a declared sandbox that is down (the agent's code never runs on the host).
const blockedOf = (w: Workflow, cwd: string, brief: string | null): string | undefined =>
  movedOf(w, cwd) ?? (!brief ? 'nothing to do: no brief' : w.sandbox?.(cwd) && !sandboxUp(cwd) ? SANDBOX_DOWN : staleBox(w, cwd));

// Done: in a sandbox the workspace shows the landed tree, what the last steps wrote included.
const finished = (w: Workflow, cwd: string): { done: true } => { handOut(w, cwd); return { done: true }; };

// One step; every halt after something ran is one row under the brief's name, the bound of every count and the cap, and ends the hand-out's hold. `line`: the halt as the step line prints it.
export async function runStep(w: Workflow, cwd: string, opts: { verify?: boolean; start?: StartPart; line?: boolean } = {}): Promise<StepResult> {
  const brief = handedBrief(w, cwd);
  let r: StepResult | Halt | undefined;
  try {
    const down = startOwn(w, cwd, brief);
    const blocked = down ? undefined : blockedOf(w, cwd, brief);
    if (blocked || !brief) return (r = { halt: blocked ?? '' });
    // A box that could not start halts the step at once: no FAIL row, no retry, no fallback.
    r = down ? { halt: down } : await stepping(cwd, () => stepped(w, cwd, brief, opts)).catch((e: unknown) => { if (isBoxDown(e)) return { halt: e.message, rows: e.rows }; throw e; });
    if ('halt' in r) { keepUsage(w, cwd, brief); appendRow(cwd, briefName(brief), 'HALT', r.halt); endHold(w, cwd, opts.verify); r = { halt: opts.line ? lineOf(r) : bounded(r.halt) }; }
    return r;
  } finally {
    if (!(r && 'step' in r)) {
      try { showOwn(cwd); } catch { /* another git holds the index: the halt is said all the same */ }
      if (outsideOf(w, cwd) && boxed(cwd)) stopSandbox(cwd);
    }
  }
}

// The engine's own box for an `outside` sandbox: started when needed, removed at done, halt or throw; a refused start halts with the runtime's words (one row).
function startOwn(w: Workflow, cwd: string, brief: string | null): string | undefined {
  if (!brief || !outsideOf(w, cwd)) return undefined;
  // Its inputs changed since its start: a fresh box in its place.
  const stale = staleInputs(w, cwd);
  if (stale.own && stale.changed.length) stopSandbox(cwd);
  if (boxed(cwd)) return undefined;
  try { startSandbox(w, cwd, ENGINE_ROOT); return undefined; } catch (e) { return isBoxDown(e) ? e.message : new BoxDown((e as Error).message).message; }
}

async function stepped(w: Workflow, cwd: string, brief: string, opts: { verify?: boolean; start?: StartPart }): Promise<StepResult | Halt> {
  const start = opts.start ?? inProcess(w);
  const halt = opts.verify ? await verifyPending(w, cwd, brief) : undefined;
  if (halt) return halt;
  // A healed step lands without a dispatch and may expose deterministic steps: route again until a hand-out, a halt or done.
  for (;;) {
    // Read fresh each pass: a verified or healed step may have landed the brief's last commit.
    const fresh = handedBrief(w, cwd);
    if (!fresh) return finished(w, cwd);
    const landed = await landDeterministic(w, cwd, fresh);
    const next = landed.routed;
    if (!('step' in next)) return 'done' in next ? finished(w, cwd) : next;
    const capped = capReached(w, cwd, landed.brief);
    if (capped) return { halt: capped };
    const r = await handOutUnits(w, cwd, next.step, start);
    if (r !== 'verify') return r;
    const halted = await verifyUnits(w, cwd, landed.brief, next.step);
    if (halted) return halted;
  }
}

// What a play needs beyond the prompt file: the dispatched agent, its model and its harness.
export interface How { agent: string; model?: string; harness?: string }

export type Play = (label: string, promptFile: string, cwd: string, how: How) => void | Promise<void>;

type Handed = Exclude<StepResult, { done: true } | { halt: string }>;

// The dispatches of one hand-out: the step, or each agent part by its label.
const dispatchesOf = (r: Handed): { label: string; promptFile: string; how: How }[] =>
  'parts' in r ? r.parts.map(p => ({ label: `${r.step}/${p.part}`, promptFile: p.promptFile, how: { agent: p.agent, model: p.model, harness: p.harness } }))
    : [{ label: r.step, promptFile: r.promptFile, how: { agent: r.agent, model: r.model, harness: r.harness } }];

// The loop with `play` dispatching every agent: a workflow's integration test and `workflowCheck`'s drive.
export async function drive(w: Workflow, cwd: string, play: Play, max = 50): Promise<StepResult> {
  let r = await runStep(w, cwd);
  for (let i = 0; i < max && 'step' in r; i++) {
    for (const d of dispatchesOf(r)) await play(d.label, d.promptFile, cwd, d.how);
    r = await runStep(w, cwd, { verify: true });
  }
  return r;
}
