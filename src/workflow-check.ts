// `workflowCheck`: a stranger's workflow checked for shape, agent files, and every agent gate red before its agent plays (unless a fallback exists).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentFileProblem } from './claude-code.js';
import { artifactChecks, handedBrief } from './artifacts.js';
import { runGate } from './gate.js';
import { findUnit } from './parts.js';
import { drive, type Play, type StepResult } from './step.js';
import { check, type Check, type Step, type Workflow } from './workflow.js';

export interface WorkflowCheck { checks: Check[]; result: StepResult }


// Every step and every part, labelled as the history labels them.
export const units = (w: Workflow): { label: string; unit: Step }[] =>
  w.steps.flatMap(s => [{ label: s.name, unit: s }, ...(s.parts ?? []).map(p => ({ label: `${s.name}/${p.name}`, unit: p }))]);

// One step with parts: none of its own agent, context or gate; parts present, distinct, and without parts.
function partsProblem(s: Step): string | null {
  if (!s.parts) return null;
  const names = s.parts.map(p => p.name);
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (s.agent || s.context || s.gate) return `"${s.name}" has parts and its own agent, context or gate`;
  if (!s.parts.length) return `"${s.name}" has no parts`;
  if (dup !== undefined) return `"${s.name}" has duplicate part "${dup}"`;
  return s.parts.some(p => p.parts) ? `"${s.name}" has parts of parts` : null;
}

// Names distinct, non-empty and readable in a row; the first step neither dispatches nor has parts (readiness before any spend); parts well formed; a gate on every unit but a parts step; a context for every agent step or part.
export function shapeChecks(w: Workflow): Check[] {
  const names = w.steps.map(s => s.name);
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  const all = units(w);
  const silent = all.filter(u => u.unit.agent && !u.unit.context).map(u => u.label);
  const gateless = all.filter(u => !u.unit.parts && !u.unit.gate).map(u => u.label);
  const parts = w.steps.map(partsProblem).filter(p => p !== null);
  const first = w.steps[0];
  // A label is `<step>/<part>` on one row, its status after it: a name with a slash, a line break or a status word is read back as another.
  const unread = all.map(u => u.unit.name).find(n => /[/\r\n]| (PASS|FAIL|HALT):/.test(n));
  return [
    check('names', !names.length ? 'no steps' : names.some(n => !n) ? 'a step has no name' : dup !== undefined ? `duplicate step name "${dup}"`
      : unread !== undefined ? `"${unread}" holds a "/", a line break, or " PASS:", " FAIL:" or " HALT:"` : null),
    check('first', first?.agent || first?.parts ? `the first step "${first.name}" dispatches an agent or has parts before any readiness gate` : null),
    check('parts', parts.length ? parts.join('; ') : null),
    check('gate', gateless.length ? `steps without a gate: ${gateless.join(', ')}` : null),
    check('context', silent.length ? `agent steps without a context: ${silent.join(', ')}` : null),
  ];
}

// One agent file: present, and as the harness requires; a plugin's `<plugin>:<agent>` is its `<agent>.md`.
function agentProblem(agentsDir: string, agent: string): string | null {
  const path = join(agentsDir, `${agent.slice(agent.lastIndexOf(':') + 1)}.md`);
  return existsSync(path) ? agentFileProblem(readFileSync(path, 'utf-8')) : `no ${path}`;
}

const agentChecks = (w: Workflow, agentsDir: string): Check[] =>
  [...new Set(units(w).map(u => u.unit.agent).filter((a): a is string => a !== undefined))].map(a => check(`agent ${a}`, agentProblem(agentsDir, a)));

// Drive with each agent gate first run on the untouched tree: it must be red unless a fallback exists, and check ids may not hold `(`, `)` or `,`; not driven if the shape failed.
export async function workflowCheck(w: Workflow, cwd: string, play: Play, agentsDir: string): Promise<WorkflowCheck> {
  const shape = shapeChecks(w);
  const checks = [...shape, ...agentChecks(w, agentsDir)];
  if (shape.some(c => c.status === 'FAIL')) return { checks, result: { halt: 'the shape failed: not driven' } };
  const seen = new Set<string>();
  const result = await drive(w, cwd, async (label, promptFile, dir, how) => {
    const step = findUnit(w, label) as Step;
    if (!seen.has(label)) {
      seen.add(label);
      const brief = handedBrief(w, dir) ?? '';
      const artifacts = artifactChecks(w, dir);
      const gate = artifacts.length ? { pass: false, checks: artifacts } : await runGate(dir, brief, step);
      const passes = !gate.pass ? '' : step.fallback ? 'the gate passes before the agent works; the fallback is the known-good path' : 'the gate passes before the agent works: it verifies nothing';
      const odd = gate.checks.map(c => c.id).filter(id => /[(),]/.test(id));
      const message = odd.length ? `a check id holds "(", ")" or ",": ${odd.join('; ')}` : passes;
      checks.push({ id: `trust ${label}`, status: (gate.pass && !step.fallback) || odd.length ? 'FAIL' : 'PASS', message });
    }
    await play(label, promptFile, dir, how);
  });
  return { checks, result };
}
