import { describe, it, expect } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo, toyBrief } from './helpers/repo.js';
import { parted } from './helpers/parted.js';
import { tempDir } from './helpers/temp-dir.js';
import { gateOf, type Check, type Workflow } from '../src/workflow.js';
import { workflowCheck } from '../src/workflow-check.js';

const outGate = (cwd: string) => gateOf([{ id: 'out', status: existsSync(join(cwd, 'out.txt')) ? 'PASS' : 'FAIL', message: existsSync(join(cwd, 'out.txt')) ? '' : 'out.txt missing' }]);

// The two-step toy: a readiness check, then an agent step whose gate wants a file.
const toy = (): Workflow => ({
  name: 'xp',
  brief: toyBrief('work'),
  steps: [
    { name: 'check', gate: () => gateOf([{ id: 'sections', status: 'PASS', message: '' }]) },
    { name: 'work', agent: 'toy-worker', model: 'haiku', context: cwd => `Write ${cwd}/out.txt.`, gate: outGate },
  ],
});
const play = (_step: string, _prompt: string, dir: string): void => { writeFileSync(join(dir, 'out.txt'), 'x'); };

const HOOK = 'hooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: xp stop-gate\n';

// An agents dir holding one file per name (default toy-worker) with the frontmatter lines given.
function agents(frontmatter = `tools: Read, Edit, Bash\n${HOOK}`, names = ['toy-worker']): string {
  const dir = tempDir('xp-agents-');
  for (const n of names) writeFileSync(join(dir, `${n}.md`), `---\nname: ${n}\n${frontmatter}---\nWork.\n`);
  return dir;
}

const fails = (checks: Check[]): string[] => checks.filter(c => c.status === 'FAIL').map(c => `${c.id}: ${c.message}`);

describe('workflowCheck', () => {
  it('passes a sound workflow: shape, agent file, the agent gate red before the play, the drive done', async () => {
    const r = await workflowCheck(toy(), repo(), play, agents());
    expect(fails(r.checks)).toEqual([]);
    expect(r.checks.map(c => c.id)).toEqual(['names', 'first', 'parts', 'gate', 'context', 'agent toy-worker', 'trust work']);
    expect(r.result).toEqual({ done: true });
  });

  it('names a duplicate or empty step name, an agent-first workflow and an agent step without a context', async () => {
    const w = toy();
    w.steps = [{ ...w.steps[1], context: undefined }, { ...w.steps[0], name: 'work' }];
    const r = await workflowCheck(w, repo(), play, agents());
    expect(fails(r.checks)).toEqual([
      'names: duplicate step name "work"',
      'first: the first step "work" dispatches an agent or has parts before any readiness gate',
      'context: agent steps without a context: work',
    ]);
    expect(r.result).toEqual({ halt: 'the shape failed: not driven' });
    const empty = toy();
    empty.steps[0].name = '';
    expect(fails((await workflowCheck(empty, repo(), play, agents())).checks)).toContain('names: a step has no name');
    expect(fails((await workflowCheck({ ...toy(), steps: [] }, repo(), play, agents())).checks)).toEqual(['names: no steps']);
  });

  it('fails a gate whose check id holds a bracket or a comma: a FAIL row lists the ids', async () => {
    const w = toy();
    w.steps[1].gate = cwd => gateOf([{ id: 'draft (v2)', status: 'FAIL', message: 'm' }, { id: 'a, b', status: 'FAIL', message: 'm' }, outGate(cwd).checks[0]]);
    expect(fails((await workflowCheck(w, repo(), play, agents())).checks)).toEqual(['trust work: a check id holds "(", ")" or ",": draft (v2); a, b']);
  });

  it('sees each agent part\'s gate red before its first play', async () => {
    const r = await workflowCheck(parted(), repo(), (label, _p, dir) => { writeFileSync(join(dir, `${label.split('/')[1]}.txt`), 'x\n'); }, agents(undefined, ['toy-a', 'toy-b']));
    expect(r.checks.filter(c => c.id.startsWith('trust')).map(c => [c.id, c.status])).toEqual([['trust check/a', 'PASS'], ['trust check/b', 'PASS']]);
    expect(r.result).toEqual({ done: true });
  });

  it('fails an agent part whose gate already passes before its first play', async () => {
    const w = parted({ a: { gate: () => gateOf([]) } });
    const r = await workflowCheck(w, repo(), (label, _p, dir) => { writeFileSync(join(dir, `${label.split('/')[1]}.txt`), 'x\n'); }, agents(undefined, ['toy-a', 'toy-b']));
    expect(r.checks.find(c => c.id === 'trust check/a')).toMatchObject({ status: 'FAIL', message: 'the gate passes before the agent works: it verifies nothing' });
  });

  it('checks a step with parts: no agent, context or gate of its own, parts named and distinct, no parts of parts, a gate on every other step, a context per agent part, its agents\' files', async () => {
    const ok = gateOf([]);
    const w: Workflow = {
      name: 'xp', brief: cwd => join(cwd, 'brief', '01-x.md'),
      steps: [
        { name: 'ready', gate: () => ok },
        { name: 'both', agent: 'toy-worker', gate: () => ok, parts: [{ name: 'a', gate: () => ok }] },
        { name: 'dup', parts: [{ name: 'a', gate: () => ok }, { name: 'a', gate: () => ok }] },
        { name: 'none', parts: [] },
        { name: 'nested', parts: [{ name: 'n', parts: [{ name: 'x', gate: () => ok }] }] },
        { name: 'silent', parts: [{ name: 'p', agent: 'ghost', gate: () => ok }] },
        { name: 'gateless' },
      ],
    };
    const r = await workflowCheck(w, repo(), () => undefined, agents());
    const red = Object.fromEntries(r.checks.filter(c => c.status === 'FAIL').map(c => [c.id, c.message]));
    expect(red.parts).toBe('"both" has parts and its own agent, context or gate; "dup" has duplicate part "a"; "none" has no parts; "nested" has parts of parts');
    expect(red.gate).toBe('steps without a gate: gateless');
    expect(red.context).toBe('agent steps without a context: both, silent/p');
    expect(red['agent ghost']).toMatch(/^no .*ghost\.md$/);
    expect(r.result).toEqual({ halt: 'the shape failed: not driven' });
  });

  it('refuses a first step with parts', async () => {
    const w: Workflow = { name: 'xp', brief: toyBrief('p'), steps: [{ name: 'p', parts: [{ name: 'a', gate: () => gateOf([]) }] }] };
    const r = await workflowCheck(w, repo(), () => undefined, agents());
    expect(r.checks.find(c => c.id === 'first')?.message).toBe('the first step "p" dispatches an agent or has parts before any readiness gate');
  });

  it('refuses an agent file that is missing or has Write; a hook is the plugin\'s, not the file\'s', async () => {
    const dir = tempDir('xp-agents-');
    expect(fails((await workflowCheck(toy(), repo(), play, dir)).checks)).toEqual([`agent toy-worker: no ${join(dir, 'toy-worker.md')}`]);
    expect(fails((await workflowCheck(toy(), repo(), play, agents(`tools: Read, Write\n${HOOK}`))).checks)).toEqual(['agent toy-worker: has Write']);
    expect(fails((await workflowCheck(toy(), repo(), play, agents('tools: Read, Edit\n'))).checks)).toEqual([]);
  });

  it('refuses an agent file with no one-line tools list: it would inherit every tool, Write too', async () => {
    expect(fails((await workflowCheck(toy(), repo(), play, agents(HOOK))).checks)).toEqual(['agent toy-worker: no one-line "tools:" list: name its tools, never Write']);
    expect(fails((await workflowCheck(toy(), repo(), play, agents(`tools:\n  - Read\n  - Write\n${HOOK}`))).checks)).toEqual(['agent toy-worker: no one-line "tools:" list: name its tools, never Write']);
  });

  it('refuses a step or part name holding a "/", a line break or a status word: its rows could not be read back', async () => {
    for (const bad of ['lint/fix', 'a\nb', 'x FAIL: y']) {
      const w = toy();
      w.steps[1].name = bad;
      expect(fails((await workflowCheck(w, repo(), play, agents())).checks)).toEqual([`names: "${bad}" holds a "/", a line break, or " PASS:", " FAIL:" or " HALT:"`]);
    }
    const withPart: Workflow = { name: 'xp', brief: toyBrief('p'), steps: [toy().steps[0], { name: 'p', parts: [{ name: 'a HALT: b', gate: () => gateOf([]) }] }] };
    expect(fails((await workflowCheck(withPart, repo(), play, agents())).checks)).toEqual(['names: "a HALT: b" holds a "/", a line break, or " PASS:", " FAIL:" or " HALT:"']);
  });

  it('finds a plugin agent\'s file by the name after the plugin prefix', async () => {
    const w = toy();
    w.steps[1].agent = 'kit:toy-worker';
    expect(fails((await workflowCheck(w, repo(), play, agents())).checks)).toEqual([]);
  });

  it('fails trust for an agent step whose gate passes on the untouched tree, unless the step has a fallback', async () => {
    const vacuous = toy();
    vacuous.steps[1].gate = () => gateOf([{ id: 'ok', status: 'PASS', message: '' }]);
    const r = await workflowCheck(vacuous, repo(), () => undefined, agents());
    expect(fails(r.checks)).toEqual(['trust work: the gate passes before the agent works: it verifies nothing']);
    expect(r.result).toEqual({ done: true });
    vacuous.steps[1].fallback = () => undefined;
    const healed = await workflowCheck(vacuous, repo(), () => undefined, agents());
    expect(fails(healed.checks)).toEqual([]);
    expect(healed.checks.find(c => c.id === 'trust work')).toEqual({ id: 'trust work', status: 'PASS', message: 'the gate passes before the agent works; the fallback is the known-good path' });
  });

  it('checks trust once per step and returns the halt of a drive the play cannot finish', async () => {
    const r = await workflowCheck(toy(), repo(), () => undefined, agents());
    expect(r.checks.filter(c => c.id === 'trust work')).toHaveLength(1);
    expect(r.result).toMatchObject({ halt: expect.stringMatching(/^work spent its tries/) });
  });
});
