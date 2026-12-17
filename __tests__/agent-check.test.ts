import { describe, it, expect } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { symlinkSync } from 'node:fs';
import { fakeRuntime } from './helpers/runtime.js';
import { startSandbox } from '../src/sandbox.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo, toyBrief } from './helpers/repo.js';
import { tempDir } from './helpers/temp-dir.js';
import { agentCheck } from '../src/index.js';
import { agentDir } from '../src/scratch.js';
import { gateOf, type Gate, type Workflow } from '../src/workflow.js';
import { workflowCheck } from '../src/workflow-check.js';

const step = agentCheck('toy-worker');
const wordOf = (text: string): string => (/the word ([0-9a-f]{8})/.exec(text) as RegExpExecArray)[1];
const write = (cwd: string, word: string): void => { writeFileSync(join(agentDir(cwd), 'agent-check'), word); };
const gate = async (cwd: string): Promise<Gate> => step.gate!(cwd, '');

describe('agentCheck', () => {
  it('a fresh word at every hand-out', () => {
    const cwd = repo();
    const [a, b] = [step.context!(cwd, ''), step.context!(cwd, '')];
    expect(wordOf(a)).not.toBe(wordOf(b));
  });

  it('the gate fails before the agent wrote the word', async () => {
    const cwd = repo();
    step.context!(cwd, '');
    expect((await gate(cwd)).pass).toBe(false);
  });

  it("the gate passes on this hand-out's word", async () => {
    const cwd = repo();
    write(cwd, wordOf(step.context!(cwd, '')));
    expect((await gate(cwd)).pass).toBe(true);
  });

  it("an earlier hand-out's word fails", async () => {
    const cwd = repo();
    write(cwd, wordOf(step.context!(cwd, '')));
    step.context!(cwd, '');
    expect((await gate(cwd)).pass).toBe(false);
  });

  it('is an agent step without a fallback', () => {
    expect(step).toMatchObject({ name: 'agent', agent: 'toy-worker' });
    expect(step.fallback).toBeUndefined();
  });

  it('the trust check passes it', async () => {
    const agents = tempDir('xp-agents-');
    writeFileSync(join(agents, 'toy-worker.md'), '---\nname: toy-worker\ntools: Read, Edit, Bash\nhooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: xp stop-gate\n---\nWork.\n');
    const w: Workflow = { name: 'xp', brief: toyBrief('agent'), steps: [{ name: 'ready', gate: () => gateOf([]) }, step] };
    const r = await workflowCheck(w, repo(), () => undefined, agents);
    expect(r.checks.find(c => c.id === 'trust agent')).toMatchObject({ status: 'PASS' });
  });
});

describe('agentCheck in a box', () => {
  // A boxed checkout: its answer file is the box's, taken through the runtime.
  function boxedCheckout(): string {
    fakeRuntime();
    const cwd = repo();
    const w: Workflow = { name: 'xp', brief: toyBrief('agent'), sandbox: () => ({ image: 'x' }), steps: [step] };
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    return cwd;
  }

  it('passes on the word the box wrote', async () => {
    const cwd = boxedCheckout();
    write(cwd, wordOf(step.context!(cwd, '')));
    expect((await gate(cwd)).pass).toBe(true);
  });

  it('never follows a link the box put at its answer to a host file holding the word', async () => {
    const cwd = boxedCheckout();
    const host = join(tempDir('xp-host-'), 'word');
    writeFileSync(host, wordOf(step.context!(cwd, '')));
    symlinkSync(host, join(agentDir(cwd), 'agent-check'));
    expect((await gate(cwd)).pass).toBe(false);
  });

  it('never waits on a FIFO the box put at its answer', async () => {
    const cwd = boxedCheckout();
    const word = wordOf(step.context!(cwd, ''));
    const fifo = join(agentDir(cwd), 'agent-check');
    execFileSync('mkfifo', [fifo]);
    const writer = spawn(process.execPath, ['-e', `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(fifo)}, ${JSON.stringify(word)}), 3000)`], { stdio: 'ignore' });
    const t0 = Date.now();
    try {
      const g = await gate(cwd);
      expect(Date.now() - t0).toBeLessThan(2500);
      expect(g.pass).toBe(false);
    } finally { try { process.kill(writer.pid as number); } catch { /* gone */ } }
  });
});
