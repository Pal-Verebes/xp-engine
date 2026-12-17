import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drive, rows, runStep, workflowCheck } from '@xp/engine';
import { tempDir } from './helpers/temp-dir.js';
import { skeleton } from '../src/workflow.js';

const ROOT = join(import.meta.dirname, '..');
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf-8' }).trim();

// The hello fixture as a repo with one commit.
function fixtureRepo(): string {
  const cwd = tempDir('skel-');
  cpSync(join(ROOT, 'fixtures', 'hello'), cwd, { recursive: true });
  git(cwd, 'init', '-q');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', 'base');
  return cwd;
}

const answer = (dir: string): void => { writeFileSync(join(dir, '01-hello.answer.md'), '# Answer\n\nThe engine knows no step.\nA workflow brings them.\nThe gate judges the file.\n'); };
const labels = (dir: string): string[] => rows(dir).map(r => r.split(' ').slice(1).join(' ').replace(/ \(tree [0-9a-f]+\)$/, ''));

describe('the skeleton workflow on the engine', () => {
  it('lands check, hands out draft with the brief in the prompt, judges the answer and archives it', async () => {
    const cwd = fixtureRepo();
    const r = await runStep(skeleton, cwd);
    expect(r).toMatchObject({ step: 'draft', agent: 'skeleton-draft', model: 'haiku', attempt: 0 });
    expect(readFileSync((r as { promptFile: string }).promptFile, 'utf-8')).toContain('## Ask');
    expect(git(cwd, 'log', '--format=%s')).toBe('skel [01-hello]: check\nbase');
    // A try that changed nothing counts two.
    expect(await runStep(skeleton, cwd, { verify: true })).toMatchObject({ step: 'draft', attempt: 2 });
    expect(labels(cwd).at(-1)).toBe('draft FAIL: answer: 01-hello.answer.md missing (checks answer)');
    writeFileSync(join(cwd, '01-hello.answer.md'), '# Answer\n\nTBD\n');
    await runStep(skeleton, cwd, { verify: true });
    expect(labels(cwd).at(-1)).toBe('draft FAIL: answer: 01-hello.answer.md: fewer than three lines | placeholder: 01-hello.answer.md holds a placeholder (checks answer, placeholder)');
    answer(cwd);
    expect(await runStep(skeleton, cwd, { verify: true })).toMatchObject({ step: 'extras' });
    writeFileSync(join(cwd, '01-hello.summary.md'), 'The gate judges the file.\n');
    expect(await runStep(skeleton, cwd, { verify: true })).toEqual({ done: true });
    expect(git(cwd, 'log', '--format=%s')).toBe('skel [01-hello]: archive\nskel [01-hello]: extras\nskel [01-hello]: draft\nskel [01-hello]: check\nbase');
    expect(git(cwd, 'status', '--porcelain')).toBe('');
    expect(existsSync(join(cwd, 'done', '01-hello', 'answer.md'))).toBe(true);
    expect(existsSync(join(cwd, 'done', '01-hello', '01-hello.md'))).toBe(true);
    expect(existsSync(join(cwd, 'briefs', '01-hello.md'))).toBe(false);
    expect(await runStep(skeleton, cwd)).toEqual({ halt: 'nothing to do: no brief' });
  });

  it('halts at check on a brief without an Ask, and lands the quoted ask as the fallback after six failures', async () => {
    const bad = fixtureRepo();
    writeFileSync(join(bad, 'briefs', '01-hello.md'), '# Hello\n\nno ask\n');
    expect(await runStep(skeleton, bad)).toEqual({ halt: 'check FAIL: ask: no ## Ask section' });
    expect(git(bad, 'log', '--format=%s')).toBe('base');
    const cwd = fixtureRepo();
    expect(await drive(skeleton, cwd, () => undefined)).toEqual({ done: true });
    expect(labels(cwd).filter(l => l.startsWith('draft PASS'))).toEqual(['draft PASS: fallback']);
    expect(labels(cwd).filter(l => l.startsWith('extras/summary PASS'))).toEqual(['extras/summary PASS: fallback']);
    expect(readFileSync(join(cwd, 'done', '01-hello', 'answer.md'), 'utf-8')).toContain('The draft did not land; the ask, quoted:');
  });

  it('hands out extras as parts: count runs at hand-out, summary is dispatched, both land as one commit', async () => {
    const cwd = fixtureRepo();
    await runStep(skeleton, cwd);
    answer(cwd);
    const r = await runStep(skeleton, cwd, { verify: true });
    expect(r).toMatchObject({ step: 'extras', parts: [{ part: 'summary', agent: 'skeleton-draft', model: 'haiku', attempt: 0 }] });
    expect(readFileSync(join(cwd, '01-hello.count.txt'), 'utf-8')).toBe('16\n');
    writeFileSync(join(cwd, '01-hello.summary.md'), 'The gate judges the file.\n');
    expect(await runStep(skeleton, cwd, { verify: true })).toEqual({ done: true });
    expect(labels(cwd).filter(l => l.startsWith('extras'))).toEqual(['extras/count PASS', 'extras/summary PASS']);
    expect(git(cwd, 'log', '--format=%s')).toBe('skel [01-hello]: archive\nskel [01-hello]: extras\nskel [01-hello]: draft\nskel [01-hello]: check\nbase');
  });

  it('passes workflow-check with its agent file', async () => {
    const play = (label: string, _prompt: string, dir: string): void => {
      if (label === 'extras/summary') writeFileSync(join(dir, '01-hello.summary.md'), 'The gate judges the file.\n');
      else answer(dir);
    };
    const r = await workflowCheck(skeleton, fixtureRepo(), play, join(ROOT, 'agents'));
    expect(r.checks.filter(c => c.status === 'FAIL')).toEqual([]);
    expect(r.result).toEqual({ done: true });
  });
});
