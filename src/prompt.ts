// The prompt file: preamble (where and how to work), the step's context, the general rules, and the last failure when retrying.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { layFence } from './fence.js';
import { harnessOf } from './harness.js';
import { posixPath } from './os.js';
import { GENERAL_RULES } from './general-rules.js';
import { failText } from './gate.js';
import { bounded, trailingFailures } from './history.js';
import { promptPath } from './scratch.js';
import { TIER } from './router.js';
import type { Gate, Step } from './workflow.js';

const retry = (detail: string): string => `

=== PREVIOUS ATTEMPT FAILED THE GATE ===
${detail}
Fix exactly this, then stop.
========================================
`;

// Three failed fixes mean the approach is wrong: the escalated attempt sees every failure and diagnoses before it edits.
const escalate = (failures: string[]): string => `

=== EVERY ATTEMPT BELOW FAILED THE GATE (NEWEST FIRST) ===
${failures.map(f => `- ${f}`).join('\n')}
Do not repeat the last fix. Find the root cause first: read the gate's text, reproduce what it checks, then change the one thing that explains every failure above. Then stop.
==============================
`;

// `first`: the red gate read after a halt, no try of an agent's and no row.
const suffix = (cwd: string, label: string, attempt: number, first?: Gate): string => {
  if (attempt === 0) return first ? retry(bounded(failText(first))) : '';
  const failures = trailingFailures(cwd, label);
  return attempt < TIER ? retry(failures[0] ?? '') : escalate(failures);
};

// One prompt file per label: the preamble (the checkout in `/`, which every shell reads; Bash eats a Windows path's backslashes), the unit's context, the general rules, the failures of its earlier attempts.
// The files no step changes, named once after the general rules.
const keepLine = (keep: string[]): string => keep.length ? `Never change ${keep.join(', ')}: the engine puts ${keep.length === 1 ? 'it' : 'them'} back as committed.\n` : '';

// An agent outside its box (`outside`): its shell is this machine's, the gate's commands the box's, on the same tree.
export const OUTSIDE_LINE = 'Your commands run on this machine; the gate runs the project\'s commands in its box, on this same tree: leave nothing you built here that a check would run (an environment, an install, a build output); remove it before you stop.\n';

export function writePrompt(cwd: string, brief: string, d: { unit: Step; label: string; attempt: number; first?: Gate; keep?: string[]; outside?: boolean }): string {
  const path = promptPath(cwd, d.label);
  const { unit: { fence }, keep = [] } = d;
  writeFileSync(path, (fence ? layFence(path, cwd, brief, { fence, keep }) : harnessOf(d.unit.harness).preamble(posixPath(cwd))) + (d.unit.context?.(cwd, brief) ?? '') + GENERAL_RULES + keepLine(keep) + (d.outside && !fence ? OUTSIDE_LINE : '') + suffix(cwd, d.label, d.attempt, d.first));
  return path;
}
