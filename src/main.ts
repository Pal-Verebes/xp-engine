// `main(workflow, argv, verbs)`: the engine's verbs (`step`, `part`, `report`, `stop-gate`) plus the workflow's own; one JSON line for step.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { loadHarnesses, uncommitted } from './own-harness.js';
import { artifactChecks, checkoutOf, handedBrief, handoutOf, movedOf, noteTranscript, pendingHandout } from './artifacts.js';
import { leftTree } from './workspace.js';
import { background, spawnDetached } from './background.js';
import { promptFileOf, readStopPayload, RELAY_WAIT_MS, STILL_RUNNING } from './claude-code.js';
import { appendRow, bounded, checksTag, consecutiveFails, treeTag } from './history.js';
import { inProcess, partOutFile, partPidFile, runPart, trackedGate, unitOf, type StartPart } from './parts.js';
import { junit, lastLine, report } from './report.js';
import { TIER } from './router.js';
import { failText, ownFiles, recordUsage } from './gate.js';
import { RELAYED_ENV, serve } from './relay.js';
import { shQuote } from './os.js';
import { isCopy, promptPath } from './scratch.js';
import { boxed, ENGINE_ROOT, runtimeOf, sandboxChecks, sandboxUp, fileText, startSandbox, stopSandbox, untilGone } from './sandbox.js';
import { capReached, runStep } from './step.js';
import { briefName, outsideOf, type Step, type Workflow } from './workflow.js';

export type Verb = (rest: string[], cwd: string) => number | Promise<number>;

const PASS = { code: 0, stderr: '' };

// The agent's dispatch: its transcript's prompt file, this workflow's hand-out of the checkout it points to (a boxed checkout's own, never a pointer the box could write), the step or part it names; none for any other agent or workflow.
function dispatchOf(w: Workflow, transcript: string | undefined, boxed?: string): { cwd: string; label: string; unit: Step; transcript: string } | undefined {
  const text = transcript ? fileText(transcript, boxed) : undefined;
  const prompt = text ? promptFileOf(text) : undefined;
  const checkout = boxed ?? (prompt ? checkoutOf(prompt) : '');
  const pending = checkout ? handoutOf(w, checkout) : undefined;
  const label = pending?.dispatched.find(d => promptPath(checkout, d.label) === prompt)?.label;
  const step = pending && w.steps.find(s => s.name === pending.step);
  const unit = step && label ? unitOf(step, label) : undefined;
  return unit && pending && label && transcript ? { cwd: checkout, label, unit, transcript } : undefined;
}

// This stop's failure, on the tree the agent left, would start a new tier.
const tierOf = (n: number): number => Math.floor(n / TIER);
const tierEnds = (cwd: string, label: string, left: string): boolean => tierOf(consecutiveFails(cwd, label, left)) !== tierOf(consecutiveFails(cwd, label));

// The agent's Stop hook: its dispatch's gate in its own run; FAIL blocks it (exit 2) with the checks until the tier's attempts are spent, then the driver escalates.
export async function stopGate(w: Workflow, input: string, opts: { start?: StartPart; waitMs?: number; last?: boolean; boxed?: string } = {}): Promise<{ code: number; stderr: string }> {
  const found = dispatchOf(w, readStopPayload(input)?.transcript, opts.boxed);
  if (!found) return PASS;
  const { cwd, label, transcript } = found;
  // The transcript first: the ledger records it whatever the gate says.
  noteTranscript(cwd, label, transcript);
  const brief = handedBrief(w, cwd);
  // HEAD moved: no try of the agent's judges it; it ends, and the driver halts.
  if (!brief || movedOf(w, cwd)) return PASS;
  // At a tier boundary, or with the cap reached, the agent ends whatever the gate says: the driver's verify judges and records it, so the hook runs none.
  // One read of the tree the agent left, for the tier test and the row alike: what the gate's run writes (a sibling part, the gate itself) never parts them.
  const left = leftTree(w, cwd);
  if (tierEnds(cwd, label, left) || capReached(w, cwd, brief)) return PASS;
  const artifacts = artifactChecks(w, cwd);
  const gate = artifacts.length ? { pass: false, checks: artifacts } : await trackedGate(cwd, label, opts.start ?? inProcess(w), { waitMs: opts.waitMs ?? RELAY_WAIT_MS, last: opts.last });
  if (!gate) return { code: 2, stderr: STILL_RUNNING };
  // A box that could not start is no attempt of the agent's: it ends, and the driver's verify halts on it.
  if (gate.pass || gate.down) return PASS;
  const text = failText(gate);
  // A blocked stop's new calls in the ledger now, so the token cap sees in-session retries.
  recordUsage(w, cwd, brief, { label, pass: false });
  appendRow(cwd, label, 'FAIL', text + checksTag(gate) + treeTag(left));
  return { code: 2, stderr: bounded(text) };
}

export const readStdin = (): Promise<string> => new Promise(resolve => {
  let data = '';
  process.stdin.setEncoding('utf-8');
  process.stdin.on('data', c => { data += c; });
  process.stdin.on('end', () => resolve(data));
});

// One line per check: 0 when all pass, else 1.
export function printChecks(checks: { status: string; id: string; message?: string }[]): number {
  for (const c of checks) process.stdout.write(`${c.status} ${c.id}${c.message ? `: ${c.message}` : ''}\n`);
  return checks.every(c => c.status === 'PASS') ? 0 : 1;
}

// The sandbox's rows, then the workflow's, one line each: 0 green, 1 on a FAIL, 2 when the doctor throws; with halt, the red rows also as a HALT row of the brief, as the step's doctor writes them.
export async function printDoctor(w: Workflow, cwd: string, halt = false): Promise<number> {
  let checks;
  try { checks = [...sandboxChecks(w, cwd), ...(await w.doctor?.(cwd) ?? [])]; } catch (e) { process.stderr.write(`${String((e as Error).message ?? e)}\n`); return 2; }
  const code = printChecks(checks);
  if (!halt || !code) return code;
  const brief = handedBrief(w, cwd);
  appendRow(cwd, brief ? briefName(brief) : 'doctor', 'HALT', `doctor FAIL: ${checks.filter(c => c.status !== 'PASS').map(c => `${c.id}: ${c.message}`).join('; ')}`);
  return code;
}

// `fn` in the box a run gets, when it gets one: started when none is up, removed after; a refused start is exit 2.
export async function inRunBox(w: Workflow, cwd: string, fn: () => Promise<number>): Promise<number> {
  if (!w.sandbox?.(cwd) || sandboxUp(cwd)) return fn();
  try { startSandbox(w, cwd, ENGINE_ROOT); } catch (e) { process.stderr.write(`${(e as Error).message}\n`); return 2; }
  try { return await fn(); } finally { stopSandbox(cwd); }
}

// `doctor`: the rows above, in the box a run gets (no relay); no login rows.
const doctorVerb = (w: Workflow): Verb => async (rest, cwd) => {
  if (rest.length) { process.stderr.write('Usage: doctor\n'); return 2; }
  // No runtime: the sandbox row says so.
  return runtimeOf() ? inRunBox(w, cwd, () => printDoctor(w, cwd)) : printDoctor(w, cwd);
};

// The workflow's verbs, and its doctor when it or its sandbox has rows.
const withDoctor = (w: Workflow, verbs: Record<string, Verb>): Record<string, Verb> => w.doctor || w.sandbox ? { ...verbs, doctor: doctorVerb(w) } : verbs;

// This CLI as it was invoked, up to the verb: a wrapper's leading arguments (a workflow folder) survive every re-run.
export const selfCommand = (argv: string[]): string[] => [process.execPath, ...process.argv.slice(1, process.argv.length - argv.length)];

// A unit's gate in its own detached process: `<self> part <label>`, its pid and output beside its verdict.
export const detached = (self: string[]): StartPart => async (cwd, label) => {
  spawnDetached(cwd, [...self, 'part', label], partOutFile(cwd, label), partPidFile(cwd, label));
};

// `report [<since>] [--junit]`: the ledger as markdown or JUnit.
function reportVerb(rest: string[], cwd: string): number {
  const args = rest.filter(a => a !== '--junit');
  if (args.length > 1) { process.stderr.write('Usage: report [<since>] [--junit]\n'); return 2; }
  process.stdout.write((rest.includes('--junit') ? junit : report)(cwd, args[0]));
  return 0;
}

// The verbs that start agents: refused while .xp-engine/ holds the human's uncommitted work and no live hand-out stands (a handed-out agent's change is the gate's to put back; after a halt the change is a person's).
export const DRIVES = ['step', 'run', 'session', 'play'];

// What a drive needs of git and lacks: a repository with a commit, run at its top, an identity to commit as; said before anything starts.
function gitLacks(cwd: string): string | undefined {
  const head = spawnSync('git', ['rev-parse', '-q', '--verify', 'HEAD'], { cwd });
  if (head.error) return `git could not start: ${head.error.message}`;
  if (head.status !== 0) return `${cwd} is not a git repository with a commit: git init && git commit --allow-empty -m Start`;
  // One root: the engine's paths are the checkout's and git's pathspecs the repository's, so a subdirectory would be two.
  const up = spawnSync('git', ['rev-parse', '--show-cdup'], { cwd, encoding: 'utf-8' }).stdout.trim();
  if (up) return `${cwd} is not the repository's top: run it from ${resolve(cwd, up)}`;
  // The engine commits as author and committer: both must resolve.
  const ident = ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].map(v => spawnSync('git', ['var', v], { cwd, encoding: 'utf-8' })).find(r => r.status !== 0);
  return ident ? `git has no identity to commit as: set git config user.name and user.email: ${ident.stderr.trim().split('\n').at(-1)}` : undefined;
}

// The project's harnesses first, but for the Stop hook (a gate needs none); a file that fails, or the run's own files (`ownFiles`) not committed before a drive, is said, false.
export async function harnessesLoaded(command: string | undefined, cwd: string, own: string[]): Promise<boolean> {
  if (command === 'stop-gate') return true;
  const lacks = DRIVES.includes(command ?? '') ? gitLacks(cwd) : undefined;
  if (lacks) { process.stderr.write(`${lacks}\n`); return false; }
  const dirty = DRIVES.includes(command ?? '') ? uncommitted(cwd, own) : [];
  if (dirty.length && !pendingHandout(cwd)?.tree) { process.stderr.write(`changes not committed where no step changes: ${dirty.join(', ')}; commit them first (\`git add -f\` one the project ignores): a run reads them from HEAD and puts them back before every gate\n`); return false; }
  try { await loadHarnesses(cwd); return true; } catch (e) { process.stderr.write(`${(e as Error).message}\n`); return false; }
}

// `stop-gate [--no-wait [--last]]`: a boxed checkout's dispatch is its own, whatever the payload points to; --no-wait answers the relay's ask at once, --last says the agent may get control back after it.
async function stopGateVerb(w: Workflow, argv: string[], cwd: string): Promise<number> {
  const r = await stopGate(w, await readStdin(), { start: detached(selfCommand(argv)), waitMs: argv.includes('--no-wait') ? 0 : undefined, last: argv.includes('--last'), boxed: boxed(cwd) ? cwd : undefined });
  if (r.stderr) process.stderr.write(r.stderr + '\n');
  return r.code;
}

// A step on the host while the checkout's box runs: its hand-out would go to the host's agents; only the box's session drives, its verbs relayed; the line that (re)opens it.
const hostBesideBox = (w: Workflow, cwd: string, argv: string[]): string | undefined =>
  w.sandbox?.(cwd) && !outsideOf(w, cwd) && !process.env[RELAYED_ENV] && sandboxUp(cwd) ? `the sandbox runs: drive it from its session, in a terminal: cd ${shQuote([cwd])} && ${shQuote([...selfCommand(argv), 'session'])}` : undefined;

export async function main(w: Workflow, argv: string[], verbs: Record<string, Verb>): Promise<number> {
  const [command, ...rest] = argv;
  const cwd = process.cwd();
  if (!(await harnessesLoaded(command, cwd, ownFiles(w, cwd)))) return 2;
  if (command === 'step') {
    const refused = hostBesideBox(w, cwd, argv);
    if (refused) { process.stderr.write(`${refused}\n`); return 2; }
    // --bg: the same step in a detached process; this call answers for it or says PENDING.
    if (rest.includes('--bg')) {
      process.stdout.write(await background(cwd, [...selfCommand(argv), 'step', ...rest.filter(a => a !== '--bg')]));
      return 0;
    }
    // A throw is a halt in its own words: the one JSON line the driver reads.
    const r = await runStep(w, cwd, { verify: rest.includes('--verify'), start: detached(selfCommand(argv)), line: !isCopy(cwd) }).catch((e: Error) => {
      process.stderr.write(`${e?.stack ?? String(e)}\n`);
      return { halt: `step crashed: ${String(e?.message ?? e).slice(-2000)}` };
    });
    process.stdout.write(lastLine(w, cwd, r));
    return 'halt' in r ? 1 : 0;
  }
  if (command === 'part') {
    if (rest.length !== 1) { process.stderr.write('Usage: part <label>\n'); return 2; }
    await runPart(w, cwd, rest[0]);
    return 0;
  }
  if (command === 'report') return reportVerb(rest, cwd);
  if (command === 'stop-gate') return stopGateVerb(w, argv, cwd);
  // The relay's server, `serve <engine pid>`, started by the sandbox's verbs, unlisted: it answers the sandbox's requests until its container or its engine is gone.
  if (command === 'serve') { await serve(w, cwd, selfCommand(argv), untilGone(cwd, Number(rest[0]))); return 0; }
  const all = withDoctor(w, verbs);
  const verb = command ? all[command] : undefined;
  if (verb) return verb(rest, cwd);
  process.stderr.write(`Usage: ${['step [--verify] [--bg]', 'part <label>', 'report [<since>] [--junit]', 'stop-gate [--no-wait]', ...Object.keys(all)].join(' | ')}\n`);
  return 2;
}
