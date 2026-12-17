// The contract the engine runs: a workflow is steps in order; the engine owns routing, gates, history and commits.
import { basename } from 'node:path';

export interface Check { id: string; status: 'PASS' | 'FAIL'; message: string }
export interface Gate { pass: boolean; checks: Check[] }

// Files and folders relative to the checkout, `$BRIEF_NAME` filled in; what is written may be read.
export interface Fence { reads: string[]; writes: string[] }

export interface Step {
  name: string;
  // Absent: a deterministic step; the engine runs the gate and commits without a dispatch.
  agent?: string;
  // The harness the agent runs on, by name (harness.ts); absent is the first, Claude Code.
  harness?: string;
  model?: string;
  // The model of attempts 4–6, after three failures on `model`; default the harness's escalation model.
  escalation?: string;
  // Prompt body; the engine adds preamble, general rules and retry suffix; a throw halts the step; the gate judges the tree.
  context?: (cwd: string, brief: string) => string;
  // Absent only on a step with parts: it lands when every part has passed.
  gate?: (cwd: string, brief: string) => Gate | Promise<Gate>;
  // After six failures: the workflow's known-good path, gated and landed as `PASS: fallback`; absent means the step halts there.
  fallback?: (cwd: string, brief: string) => void | Promise<void>;
  // An agent step with nothing to do: true lands it like a deterministic step, its gate run without a dispatch; asked only before the step is handed out.
  skip?: (cwd: string, brief: string) => boolean;
  // Its agent has no shell, and the plugin's hook opens these paths to its tools and no other (fence.ts).
  fence?: Fence;
  // Steps run together and landed as one commit; a step with parts has no agent, context or gate of its own.
  parts?: Step[];
}

// Where agents work: a container from `image` (built from `build`, a directory holding a Containerfile, when missing), egress to `hosts` only, `mounts` read-only.
// `base`: the image `build` starts from, passed as `--build-arg BASE=<base.image>`.
// `outside`: agents work in the checkout; the box runs only project commands, and the engine starts and removes it.
export interface Sandbox { image: string; hosts?: string[]; mounts?: string[]; build?: string; base?: Sandbox; outside?: boolean }
// The workflow's box is one its agents work outside of.
export const outsideOf = (w: Workflow, cwd: string): boolean => !!w.sandbox?.(cwd)?.outside;

export interface Workflow {
  // What a project needs before this workflow's first step, as rows: the engine halts on a FAIL and offers it as `doctor`.
  doctor?: (cwd: string) => Check[] | Promise<Check[]>;
  // Commit subject prefix: `<name> [<brief>]: <step>`.
  name: string;
  // The active input file, absolute; null when there is nothing to do.
  brief: (cwd: string) => string | null;
  // The cap per brief, in tokens of every kind: the engine hands nothing out once the brief's ledger rows reach it; absent, or undefined, is no cap.
  cap?: (cwd: string) => number | undefined;
  steps: Step[];
  // Declared: every agent works in the engine's sandbox, on a workspace brought back before each gate; absent, in the checkout.
  sandbox?: (cwd: string) => Sandbox | undefined;
  // Paths no step ever changes: put back as HEAD has them before every gate, named in every prompt.
  dontChangeEver?: (cwd: string) => string[];
  // Folders the workflow writes: committed whatever the project ignores, by their own ignores alone.
  owns?: (cwd: string) => string[];
  // The project's compose stack: its files and the services started beside the box; undefined, none.
  compose?: (cwd: string) => Compose | undefined;
}

// A project's compose files and the services the stack starts from them.
export interface Compose { files: string[]; services: string[] }

export const WORK_DIR = '.xp';
export const briefName = (brief: string): string => basename(brief, '.md');
export const subjectOf = (w: Workflow, brief: string, step: string): string => `${w.name} [${briefName(brief)}]: ${step}`;

// Every agent unit that names no harness put on this one (a run's `--harness`); a unit that names its own keeps it.
const unitOn = (name: string) => (s: Step): Step => ({
  ...s,
  ...(s.agent ? { harness: s.harness ?? name } : {}),
  ...(s.parts ? { parts: s.parts.map(unitOn(name)) } : {}),
});
export const onHarness = (w: Workflow, name: string | undefined): Workflow => name ? { ...w, steps: w.steps.map(unitOn(name)) } : w;

// A unit's address: the harness and model it runs on, and the agent that runs it, from the workflow's own config, keyed by label (`<step>` or `<step>/<part>`).
export interface Address { harness?: string; model?: string; agent?: string }

// Every agent unit the map names put on its address; a deterministic unit and an unnamed one are unchanged.
const placed = (map: Record<string, Address>, label: string) => (s: Step): Step => ({
  ...s,
  ...(s.agent ? map[label] ?? {} : {}),
  ...(s.parts ? { parts: s.parts.map(p => placed(map, `${label}/${p.name}`)(p)) } : {}),
});
export const addressed = (w: Workflow, map: Record<string, Address>): Workflow => ({ ...w, steps: w.steps.map(s => placed(map, s.name)(s)) });
export const gateOf = (checks: Check[]): Gate => ({ pass: checks.every(c => c.status === 'PASS'), checks });
// A row from a problem: FAIL with it, else PASS with the note.
export const check = (id: string, problem: string | null, note = ''): Check => ({ id, status: problem ? 'FAIL' : 'PASS', message: problem ?? note });
