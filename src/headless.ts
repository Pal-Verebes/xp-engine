// Headless verbs: `run [--bg] [--harness <name>]` (the engine dispatches every agent) and `play <label> [--bg]` (one pending dispatch on its harness).
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { handoutOf } from './artifacts.js';
import { background, spawnDetached } from './background.js';
import { RELAY_WAIT_MS } from './claude-code.js';
import { modelFor } from './gate.js';
import { harnessOf, harnessPlay, type Plugin, type Runner } from './harness.js';
import { appendRow, consecutiveFails } from './history.js';
import { printDoctor, selfCommand, type Verb } from './main.js';
import { findUnit } from './parts.js';
import { lastLine } from './report.js';
import { containerOf, loginChecks, runtimeOf, sandboxRunner, serverPidFile, startSandbox, stopSandbox } from './sandbox.js';
import { fileOf, promptPath, scratchDir } from './scratch.js';
import { drive, type How } from './step.js';
import { onHarness, outsideOf, type Workflow } from './workflow.js';

const RUN_USAGE = 'Usage: run [--bg] [--harness <name>]\n';
const PLAY_USAGE = 'Usage: play <label> [--bg]\n';

// The verb's result as the engine's line; exit 0 done, 1 halt, 2 when the loop broke (a harness that cannot run counts no attempt).
async function driven(w: Workflow, cwd: string, plugin: Plugin, runner?: Runner): Promise<number> {
  try {
    // No round cap: the tiers bound each step and the workflow's token cap, if it sets one, the run; else the job's timeout does.
    const r = await drive(w, cwd, harnessPlay({ run: runner, plugin }), Infinity);
    process.stdout.write(lastLine(w, cwd, r));
    return 'done' in r ? 0 : 'halt' in r ? 1 : 2;
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    return 2;
  }
}

// Run fn in a fresh sandbox with its relay server after a green in-box doctor, removing it after; a refused start is exit 2, a red doctor its own code.
async function withSandbox(w: Workflow, cwd: string, how: { plugin: Plugin; server: string[] }, fn: () => number | Promise<number>): Promise<number> {
  try { startSandbox(w, cwd, how.plugin.dir); } catch (e) { process.stderr.write(`${(e as Error).message}\n`); return 2; }
  spawnDetached(cwd, [...how.server, 'serve', String(process.pid)], join(scratchDir(cwd), 'relay.out'), serverPidFile(cwd));
  try {
    const doctor = await printDoctor(w, cwd, true);
    return doctor === 0 ? await fn() : doctor;
  } finally { stopSandbox(cwd); }
}

// `run`: `choose` names the workflow the checkout is in; --harness puts every unit that names none on it; --bg as `step --bg`.
export const runVerb = (choose: (cwd: string) => Workflow, plugin: Plugin, runner?: Runner, server?: string[]): Verb => async (rest, cwd) => {
  const at = rest.indexOf('--harness');
  const harness = at >= 0 ? rest[at + 1] : undefined;
  const others = rest.filter((a, i) => a !== '--bg' && (at < 0 || (i !== at && i !== at + 1)));
  if (others.length || (at >= 0 && (!harness || harness.startsWith('--')))) { process.stderr.write(RUN_USAGE); return 2; }
  if (rest.includes('--bg')) {
    process.stdout.write(await background(cwd, [...selfCommand(['run', ...rest]), 'run', ...rest.filter(a => a !== '--bg')]));
    return 0;
  }
  const w = onHarness(choose(cwd), harness);
  // No box, or one its agents work outside of (the engine starts that one): the agents run here.
  if (!w.sandbox?.(cwd) || outsideOf(w, cwd)) return driven(w, cwd, plugin, runner);
  const login = loginGate(w, cwd);
  if (login !== 0) return login;
  return withSandbox(w, cwd, { plugin, server: server ?? selfCommand(['run', ...rest]) }, () => driven(w, cwd, plugin, runner ?? sandboxRunner));
};

// This workflow's pending hand-out's dispatch of the label: its prompt file, and how to play it (the unit's agent, the attempt's model, its harness); none when nothing of the label is pending, or the unit has no agent.
function pendingOf(w: Workflow, cwd: string, label: string): { promptFile: string; how: How } | undefined {
  const d = handoutOf(w, cwd)?.dispatched.find(x => x.label === label);
  const unit = d && findUnit(w, label);
  if (!d || !unit?.agent) return undefined;
  return { promptFile: promptPath(cwd, label), how: { agent: unit.agent, model: modelFor(unit, consecutiveFails(cwd, label)), harness: unit.harness } };
}

// `play <label>`: the dispatch on its harness, `{"played": label}` on exit 0; no such pending label or a failed process is exit 2 with the reason and a HALT row.
export const playVerb = (choose: (cwd: string) => Workflow, plugin: Plugin, runner?: Runner): Verb => async (rest, cwd) => {
  const [label] = rest.filter(a => a !== '--bg');
  if (!label || rest.some(a => a !== '--bg' && a !== label)) { process.stderr.write(PLAY_USAGE); return 2; }
  if (rest.includes('--bg')) {
    process.stdout.write(await background(cwd, [...selfCommand(['play', ...rest]), 'play', label], RELAY_WAIT_MS, `play-${fileOf(label)}`));
    return 0;
  }
  const w = choose(cwd);
  const found = pendingOf(w, cwd, label);
  if (!found) { process.stderr.write(`no pending hand-out for ${label}\n`); return 2; }
  try {
    // Its harness's login in the box first: the session the setup hands over to checks none.
    const red = loginChecks(w, cwd, found.how).find(r => r.status === 'FAIL');
    if (red) throw new Error(`${label}: ${red.message}`);
    await harnessPlay({ run: runner ?? (w.sandbox?.(cwd) && !outsideOf(w, cwd) ? sandboxRunner : undefined), plugin })(label, found.promptFile, cwd, found.how);
  } catch (e) {
    const message = (e as Error).message;
    // A failed harness is a halt: the row restarts the tries and the token cap (a harness left to the default is not named).
    appendRow(cwd, label, 'HALT', `${label}${found.how.harness ? ` on ${found.how.harness}` : ''}: ${message}`);
    process.stderr.write(`${message}\n`);
    return 2;
  }
  process.stdout.write(JSON.stringify({ played: label }) + '\n');
  return 0;
};

// The run's login rows before the box starts: 0 when every harness has one; a red row printed, 1; an unknown harness, its message, 2.
function loginGate(w: Workflow, cwd: string): number {
  let rows;
  try { rows = loginChecks(w, cwd); } catch (e) { process.stderr.write(`${(e as Error).message}\n`); return 2; }
  const red = rows.filter(r => r.status === 'FAIL');
  for (const r of red) process.stdout.write(`FAIL ${r.id}: ${r.message}\n`);
  return red.length ? 1 : 0;
}

// `session [<first prompt>]`: the first harness's interactive command inside the workflow's sandbox (the prompt appended), the terminal attached; `shell` passes `command` (`sh`) and takes nothing. No login rows: a login inside the box is made here. Its exit code.
export const sessionVerb = (choose: (cwd: string) => Workflow, plugin: Plugin, server?: string[], command?: string[]): Verb => async (rest, cwd) => {
  const verb = command ? 'shell' : 'session';
  if (rest.length > (command ? 0 : 1)) { process.stderr.write(command ? 'Usage: shell\n' : 'Usage: session [<first prompt>]\n'); return 2; }
  const w = choose(cwd);
  if (!w.sandbox?.(cwd)) { process.stderr.write(`${verb}: the workflow declares no sandbox\n`); return 2; }
  const argv = command ?? [...harnessOf().sandbox.session?.(plugin) ?? [], ...rest];
  return withSandbox(w, cwd, { plugin, server: server ?? selfCommand([verb, ...rest]) }, () =>
    spawnSync(runtimeOf() as string, ['exec', '-it', '-w', cwd, containerOf(cwd), ...argv], { stdio: 'inherit' }).status ?? 1);
};
