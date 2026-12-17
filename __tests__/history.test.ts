import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers/temp-dir.js';
import { repo } from './helpers/repo.js';
import { recordHandout } from '../src/artifacts.js';
import { appendRow, rows, consecutiveFails, fallbackDue, lastFailure, trailingFailures, haltedLast, lastHalt, treeTag, checksTag, isHalt, parseRow } from '../src/history.js';

describe('gate history', () => {
  it('appends one line per row, creating .xp, with newlines in the detail folded', () => {
    const cwd = tempDir('xp-hist-');
    appendRow(cwd, 'demo', 'FAIL', 'rows: 16 rows\nreplay: FAIL add-2');
    appendRow(cwd, 'demo', 'PASS');
    const text = readFileSync(join(cwd, '.xp', '.gate-history'), 'utf-8');
    expect(text.split('\n').filter(Boolean)).toHaveLength(2);
    expect(text).toMatch(/^\S+ demo FAIL: rows: 16 rows \| replay: FAIL add-2\n\S+ demo PASS\n$/);
    expect(rows(cwd)).toHaveLength(2);
  });

  it('folds every line break a reader splits on: a lone CR or U+2028 leaves the row readable', () => {
    const cwd = tempDir('xp-hist-');
    ['10%\r20%', 'a\u2028b', 'c\u2029d'].forEach((text, i) => appendRow(cwd, 'demo', 'FAIL', text + treeTag(`${i}`)));
    expect(consecutiveFails(cwd, 'demo')).toBe(3);
    appendRow(cwd, '01-x', 'HALT', 'x\ry');
    expect(isHalt(rows(cwd).at(-1) as string)).toBe(true);
    expect(rows(cwd).map(r => parseRow(r)?.detail)).toEqual(['10% | 20%', 'a | b', 'c | d', 'x | y']);
  });

  it('bounds a long detail as a halt is bounded, its check list and tree kept', () => {
    const cwd = tempDir('xp-hist-');
    const gate = { pass: false, checks: [{ id: 'out', status: 'FAIL' as const, message: '' }] };
    appendRow(cwd, 'demo', 'FAIL', `head${'x'.repeat(100_000)}tail${checksTag(gate)}${treeTag('abc')}`);
    const row = rows(cwd)[0];
    expect(row.length).toBeLessThan(4100);
    expect(parseRow(row)).toMatchObject({ checks: ['out'], tree: 'abc', detail: expect.stringMatching(/^headx+… \(cut; 100008 characters\) x+tail$/) });
  });

  it('tags no check list on a failure with no failed check', () => {
    expect(checksTag({ pass: false, checks: [] })).toBe('');
  });

  it('reads a history checked out with CRLF as git holds it', () => {
    const cwd = tempDir('xp-hist-');
    appendRow(cwd, 'demo', 'FAIL', 'replay: FAIL add-2');
    const file = join(cwd, '.xp', '.gate-history');
    writeFileSync(file, readFileSync(file, 'utf-8').replace(/\n/g, '\r\n'));
    expect(rows(cwd)).toEqual([expect.stringMatching(/ demo FAIL: replay: FAIL add-2$/)]);
    expect(lastFailure(cwd, 'demo')).toBe('replay: FAIL add-2');
  });

  it('counts consecutive trailing FAIL rows per label and returns the last failure detail', () => {
    const cwd = tempDir('xp-hist-');
    expect(consecutiveFails(cwd, 'demo')).toBe(0);
    appendRow(cwd, 'demo', 'FAIL', 'one');
    appendRow(cwd, 'scaffold', 'PASS');
    appendRow(cwd, 'demo', 'FAIL', 'two');
    expect(consecutiveFails(cwd, 'demo')).toBe(2);
    expect(lastFailure(cwd, 'demo')).toBe('two');
    appendRow(cwd, 'demo', 'PASS');
    expect(consecutiveFails(cwd, 'demo')).toBe(0);
    expect(lastFailure(cwd, 'demo')).toBeUndefined();
  });

  it('reads rows in append order, a row written after a clock stepped back last', () => {
    const cwd = tempDir('xp-hist-');
    appendRow(cwd, 'implement', 'PASS');
    const file = join(cwd, '.xp', '.gate-history');
    writeFileSync(file, readFileSync(file, 'utf-8') + '2026-11-05T10:00:00.000Z implement FAIL: old\n2026-11-05T10:01:00.000Z implement FAIL: old\n');
    expect(rows(cwd)[0]).toMatch(/ implement PASS$/);
    expect(consecutiveFails(cwd, 'implement')).toBe(2);
  });

  it('does not confuse a label that is a prefix of another', () => {
    const cwd = tempDir('xp-hist-');
    appendRow(cwd, 'demo-review', 'FAIL', 'x');
    expect(consecutiveFails(cwd, 'demo')).toBe(0);
  });

  it('counts three stops on one tree as one try', () => {
    const cwd = tempDir('xp-hist-');
    for (let i = 0; i < 3; i++) appendRow(cwd, 'demo', 'FAIL', `x${treeTag('aaa')}`);
    expect(consecutiveFails(cwd, 'demo')).toBe(1);
    appendRow(cwd, 'demo', 'FAIL', `x${treeTag('bbb')}`);
    expect(consecutiveFails(cwd, 'demo')).toBe(2);
  });

  it("strips the tree from a failure's detail", () => {
    const cwd = tempDir('xp-hist-');
    appendRow(cwd, 'demo', 'FAIL', 'x (tree abc123)');
    expect(trailingFailures(cwd, 'demo')).toEqual(['x']);
    expect(lastFailure(cwd, 'demo')).toBe('x');
  });

  it('starts the count again after a halt', () => {
    const cwd = tempDir('xp-hist-');
    appendRow(cwd, 'demo', 'FAIL', `a${treeTag('t1')}`);
    appendRow(cwd, 'demo', 'FAIL', `a${treeTag('t2')}`);
    appendRow(cwd, 'demo', 'HALT', 'no fallback');
    expect(haltedLast(cwd, 'demo')).toBe(true);
    expect(consecutiveFails(cwd, 'demo')).toBe(0);
    appendRow(cwd, 'demo', 'FAIL', `a${treeTag('t3')}`);
    expect(consecutiveFails(cwd, 'demo')).toBe(1);
    expect(haltedLast(cwd, 'demo')).toBe(false);
  });

  it("an old brief's halt bounds a new brief's count", () => {
    const cwd = tempDir('xp-hist-');
    appendRow(cwd, 'work', 'FAIL', 'one');
    appendRow(cwd, 'work', 'FAIL', 'two');
    appendRow(cwd, '00-old', 'HALT', 'work failed');
    appendRow(cwd, 'work', 'FAIL', 'three');
    expect(consecutiveFails(cwd, 'work')).toBe(1);
  });

  it('names the newest halt of any label by its time', () => {
    const cwd = tempDir('xp-hist-');
    expect(lastHalt(cwd)).toBeUndefined();
    appendRow(cwd, '00-old', 'HALT', 'a');
    appendRow(cwd, '01-new', 'HALT', 'b');
    appendRow(cwd, 'work', 'FAIL', 'c');
    expect(lastHalt(cwd)).toBe(rows(cwd)[1].split(' ')[0]);
  });

  it('reads a halt of any label as the last row of a label that failed before it, never of one that did not', () => {
    const cwd = tempDir('xp-hist-');
    appendRow(cwd, 'work', 'FAIL', 'one');
    appendRow(cwd, 'other', 'PASS');
    appendRow(cwd, '01-x', 'HALT', 'work failed');
    expect(haltedLast(cwd, 'work')).toBe(true);
    expect(haltedLast(cwd, 'other')).toBe(false);
    expect(haltedLast(cwd, 'fresh')).toBe(false);
  });

  it('reads the gate first after two halts in a row', () => {
    const cwd = tempDir('xp-hist-');
    appendRow(cwd, 'work', 'FAIL', 'one');
    appendRow(cwd, '01-x', 'HALT', 'work failed 6 times');
    appendRow(cwd, '01-x', 'HALT', 'doctor FAIL: own: missing');
    expect(haltedLast(cwd, 'work')).toBe(true);
  });

  it('counts an untagged failure as one try', () => {
    const cwd = tempDir('xp-hist-');
    appendRow(cwd, 'demo', 'FAIL', 'one');
    appendRow(cwd, 'demo', 'FAIL', 'one');
    expect(consecutiveFails(cwd, 'demo')).toBe(2);
  });

  it('reads a halt under a name with a space as a halt', () => {
    const cwd = tempDir('xp-hist-');
    appendRow(cwd, 'work', 'FAIL', 'one');
    appendRow(cwd, 'add login', 'HALT', 'work failed');
    expect(isHalt(rows(cwd)[1])).toBe(true);
    expect(haltedLast(cwd, 'work')).toBe(true);
    expect(consecutiveFails(cwd, 'work')).toBe(0);
    expect(lastHalt(cwd)).toBe(rows(cwd)[1].split(' ')[0]);
  });

  it('parses a FAIL row into its parts, its check names as a list whatever the messages hold', () => {
    const row = '2026-11-05T10:00:00.000Z check/a b FAIL: lint: a | b | test lint: x | y (checks lint, test lint) (tree abc)';
    expect(parseRow(row)).toEqual({ ts: '2026-11-05T10:00:00.000Z', label: 'check/a b', status: 'FAIL', detail: 'lint: a | b | test lint: x | y', checks: ['lint', 'test lint'], tree: 'abc' });
  });

  it('parses an old row with no check list as an empty list, a PASS and a halt, and no other line', () => {
    expect(parseRow('2026-11-05T10:00:00.000Z work FAIL: one (tree abc)')).toEqual({ ts: '2026-11-05T10:00:00.000Z', label: 'work', status: 'FAIL', detail: 'one', checks: [], tree: 'abc' });
    expect(parseRow('2026-11-05T10:00:00.000Z work PASS')).toEqual({ ts: '2026-11-05T10:00:00.000Z', label: 'work', status: 'PASS', detail: '', checks: [] });
    expect(parseRow('2026-11-05T10:00:00.000Z 01-x HALT: work FAIL: x')).toMatchObject({ label: '01-x', status: 'HALT', detail: 'work FAIL: x' });
    expect(parseRow('not a row')).toBeNull();
  });
});

describe('fallbackDue after its fallback passed', () => {
  const w = { name: 'xp' };
  const handOut = (cwd: string, passed: string[]): void => recordHandout(w, cwd, 'fix', { brief: join(cwd, 'brief', '01-x.md'), dispatched: passed.length ? [] : [{ label: 'fix' }], passed });

  it('is true for the landing verify of the hand-out that carries the fallback\'s PASS, a halt row after it skipped', () => {
    const cwd = repo();
    appendRow(cwd, 'fix', 'PASS', 'fallback');
    handOut(cwd, ['fix']);
    expect(fallbackDue(cwd, 'fix')).toBe(true);
    appendRow(cwd, 'fix/b', 'HALT', 'fix/b spent its tries and its fallback failed too');
    expect(fallbackDue(cwd, 'fix')).toBe(true);
  });

  it('is false for the next brief\'s first attempt: a fresh hand-out carries no PASS', () => {
    const cwd = repo();
    appendRow(cwd, 'fix', 'PASS', 'fallback');
    handOut(cwd, []);
    expect(fallbackDue(cwd, 'fix')).toBe(false);
  });
});
