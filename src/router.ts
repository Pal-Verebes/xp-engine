// Router: git is the state; a step is landed when its commit subject is in HEAD's history; the next step is the first not landed.
import { execFileSync } from 'node:child_process';
import { subjectOf, type Step, type Workflow } from './workflow.js';

export type Next = { step: Step } | { done: true };
// Three attempts per tier: same model, then the escalation model, then the fallback.
export const TIER = 3;

// The subjects of HEAD's history, newest first; none without a commit.
export function subjects(cwd: string): string[] {
  try {
    return execFileSync('git', ['log', '--format=%s'], { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: Infinity }).split('\n');
  } catch {
    return [];
  }
}

export function nextStep(w: Workflow, cwd: string, brief: string): Next {
  const landed = new Set(subjects(cwd));
  const step = w.steps.find(s => !landed.has(subjectOf(w, brief, s.name)));
  if (!step) return { done: true };
  return { step };
}
