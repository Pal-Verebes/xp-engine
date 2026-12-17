import { describe, it, expect } from 'vitest';
import { mkdirSync, appendFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { repo, git } from './helpers/repo.js';
import { report, junit } from '../src/report.js';

// A commit at a given time, as the engine lands a step.
const land = (cwd: string, subject: string, at: string): void => {
  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', subject], { cwd, env: { ...process.env, GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at } });
};
const row = (cwd: string, line: string): void => { mkdirSync(join(cwd, '.xp'), { recursive: true }); appendFileSync(join(cwd, '.xp', '.gate-history'), `${line}\n`); };
const usage = (cwd: string, ts: string, brief: string, step: string, status: string, model: string, tokens: number): void => {
  appendFileSync(join(cwd, '.xp', 'usage.tsv'), [ts, brief, step, status, model, tokens, 0, 0, 0, 0, 60000].join('\t') + '\n');
};

// Two briefs: 01-a lands implement and check (a part), 02-b lands implement after two failed attempts, then fix is in flight with one failed attempt.
function twoBriefs(): { cwd: string; base: string } {
  const cwd = repo();
  const base = git(cwd, 'rev-parse', 'HEAD');
  row(cwd, '2030-01-01T10:10:00.100Z implement PASS');
  usage(cwd, '2030-01-01T10:10:00.000Z', '01-a', 'implement', 'PASS', 'claude-sonnet-5-5', 1500);
  land(cwd, 'xp [01-a]: implement', '2030-01-01T10:10:00Z');
  row(cwd, '2030-01-01T10:15:00.200Z check/review PASS');
  usage(cwd, '2030-01-01T10:15:00.100Z', '01-a', 'check/review', 'PASS', 'claude-sonnet-5-5', 500);
  row(cwd, '2030-01-01T10:15:00.300Z check PASS');
  land(cwd, 'xp [01-a]: check', '2030-01-01T10:15:00Z');
  row(cwd, '2030-01-01T10:20:00.000Z implement FAIL: suite: 2 failed');
  usage(cwd, '2030-01-01T10:20:00.000Z', '02-b', 'implement', 'FAIL', 'claude-sonnet-5-5', 1000);
  row(cwd, `2030-01-01T10:25:00.000Z implement FAIL: frozen: ${'x'.repeat(400)}`);
  usage(cwd, '2030-01-01T10:25:00.000Z', '02-b', 'implement', 'FAIL', 'claude-sonnet-5-5', 1000);
  row(cwd, '2030-01-01T10:30:00.500Z implement PASS');
  usage(cwd, '2030-01-01T10:30:00.400Z', '02-b', 'implement', 'PASS', 'claude-opus-5-5', 2000000);
  land(cwd, 'xp [02-b]: implement', '2030-01-01T10:30:00Z');
  row(cwd, '2030-01-01T10:40:00.000Z fix FAIL: lint: a <b> & "c"');
  usage(cwd, '2030-01-01T10:40:00.000Z', '02-b', 'fix', 'FAIL', 'claude-sonnet-5-5', 700);
  return { cwd, base };
}

describe('report: what a run did, from the engine\'s own logs and commits', () => {
  it('shows a step that took over an hour in hours and minutes', () => {
    const cwd = repo();
    const base = git(cwd, 'rev-parse', 'HEAD');
    row(cwd, '2030-01-01T10:00:00.100Z implement PASS');
    land(cwd, 'xp [03-c]: implement', '2030-01-01T10:00:00Z');
    row(cwd, '2030-01-01T11:05:30.100Z check PASS');
    land(cwd, 'xp [03-c]: check', '2030-01-01T11:05:30Z');
    expect(report(cwd, base)).toContain('| check | landed | 1 | 1h 5m |');
  });

  it('prints every brief landed since a rev, each step\'s attempts, time, tokens and model, failed attempts, and the step not landed', () => {
    const { cwd, base } = twoBriefs();
    expect(report(cwd, base)).toBe([
      '**01-a**',
      '',
      '| Step | Result | Attempts | Time | Tokens | Model |',
      '|---|---|---|---|---|---|',
      '| implement | landed | 1 |  | 1.5k | claude-sonnet-5-5 |',
      '| check | landed | 1 | 5m 0s | 500 | claude-sonnet-5-5 |',
      '',
      '**02-b**',
      '',
      '| Step | Result | Attempts | Time | Tokens | Model |',
      '|---|---|---|---|---|---|',
      '| implement | landed | 3 | 15m 0s | 2.0M | claude-sonnet-5-5, claude-opus-5-5 |',
      '| fix | not landed | 1 | 10m 0s | 700 | claude-sonnet-5-5 |',
      '',
      '- 10:20 implement: suite: 2 failed',
      `- 10:25 implement: frozen: ${'x'.repeat(292)}…`,
      '- 10:40 fix: lint: a <b> & "c"',
      '',
      '**Total:** 3 steps landed, 3 failed attempts, 30m 0s, 2.0M tokens',
      '',
    ].join('\n'));
  });

  it('without a rev, or with one git does not know, reports the brief of the last landed step', () => {
    const { cwd } = twoBriefs();
    expect(report(cwd)).toMatch(/^\*\*02-b\*\*\n/);
    expect(report(cwd, '0000000000000000000000000000000000000000')).toBe(report(cwd));
  });

  it('leaves control characters out of the JUnit XML: tool output carries colour codes XML 1.0 forbids', () => {
    const cwd = repo();
    row(cwd, '2030-01-01T10:00:00.000Z fix FAIL: lint: \u001b[31mred\u001b[0m');
    expect(junit(cwd)).toContain('<system-out>10:00 fix: lint: [31mred[0m</system-out>');
  });

  it('leaves out rows older than the last landed step that no step landed: a halted earlier run is not the step in flight', () => {
    const cwd = repo();
    row(cwd, '2030-01-01T09:00:00.000Z demo FAIL: replay: stale');
    usage(cwd, '2030-01-01T09:00:00.000Z', '00-old', 'demo', 'FAIL', 'claude-sonnet-5-5', 300);
    row(cwd, '2030-01-01T10:10:00.100Z implement PASS');
    land(cwd, 'xp [01-a]: implement', '2030-01-01T10:10:00Z');
    expect(report(cwd)).not.toContain('not landed');
    expect(report(cwd)).not.toContain('stale');
  });

  it('prints the same as JUnit XML: a suite per brief, a case per step, a failure for the step not landed, attempts in its output, XML escaped', () => {
    const { cwd, base } = twoBriefs();
    const xml = junit(cwd, base);
    expect(xml).toContain('<testsuite name="02-b" tests="2" failures="1">');
    expect(xml).toContain('<testcase name="implement" time="900"><system-out>10:20 implement: suite: 2 failed');
    expect(xml).toContain('<testcase name="fix" time="600"><failure message="not landed"/><system-out>10:40 fix: lint: a &lt;b&gt; &amp; &quot;c&quot;</system-out></testcase>');
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>\n<testsuites>/);
  });

  it('shows a failure without its tree', () => {
    const cwd = repo();
    const base = git(cwd, 'rev-parse', 'HEAD');
    row(cwd, '2030-01-01T10:00:00.000Z implement FAIL: suite: 2 failed (tree abc123)');
    expect(report(cwd, base)).toContain('suite: 2 failed');
    expect(report(cwd, base)).not.toContain('(tree');
  });

  it('shows a failed attempt of a step named with a space', () => {
    const cwd = repo();
    row(cwd, '2030-01-01T10:40:00.000Z my step FAIL: lint: too long');
    expect(report(cwd)).toContain('my step: lint: too long');
  });
});
