import { describe, it, expect } from 'vitest';
import { repo, commit } from './helpers/repo.js';
import { appendRow } from '../src/history.js';
import { nextStep } from '../src/router.js';
import { gateOf, type Workflow } from '../src/workflow.js';

const ok = () => gateOf([]);
const w: Workflow = {
  name: 'xp',
  brief: () => '/any/02-new.md',
  steps: [{ name: 'scaffold', gate: ok }, { name: 'demo', agent: 'xp-demo', gate: ok }],
};
const BRIEF = '/any/02-new.md';

describe('nextStep', () => {
  it('routes the first step whose commit subject is missing', () => {
    const cwd = repo();
    expect(nextStep(w, cwd, BRIEF)).toMatchObject({ step: { name: 'scaffold' } });
    commit(cwd, 'xp [02-new]: scaffold');
    expect(nextStep(w, cwd, BRIEF)).toMatchObject({ step: { name: 'demo' } });
    appendRow(cwd, 'demo', 'FAIL', 'rows: none');
    expect(nextStep(w, cwd, BRIEF)).toMatchObject({ step: { name: 'demo' } });
    commit(cwd, 'xp [02-new]: demo');
    expect(nextStep(w, cwd, BRIEF)).toEqual({ done: true });
  });

  it('ignores commits of another brief', () => {
    const cwd = repo();
    commit(cwd, 'xp [01-old]: scaffold');
    expect(nextStep(w, cwd, BRIEF)).toMatchObject({ step: { name: 'scaffold' } });
  });
});
