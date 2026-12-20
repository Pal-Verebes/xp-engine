// The skills' case script on real folders: it writes in .xp-engine/ and the engine's cache alone, and prints no held-back name before the proof.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { ROOT } from '../src/cli.js';
import { call, commit, differ, FLOW, flow, fresh, get, gitHere, land, letters, ok, put, run, snap, start, take, there } from './helpers/copied.js';

const cases = (dir: string, ...args: string[]): string => ok(dir, 'node', [join(ROOT, 'skills/build/cases.mjs'), ...args]);
const refused = (dir: string, ...args: string[]): string => { const r = run(dir, 'node', [join(ROOT, 'skills/build/cases.mjs'), ...args]); expect(r.status, args.join(' ')).toBe(1); return r.stderr; };
const theirs = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(snap(dir)).filter(([f]) => f !== '.' && !f.startsWith('.xp-engine')));

// Eleven in order, the last still without its answer, one of them a folder.
function eleven(name: string): string {
  const dir = fresh(name);
  for (let i = 1; i <= 11; i++) put(dir, i === 3 ? 'in/case 3/a.txt' : `in/case ${i}`, `\nfirst of ${i}\nsecond\n`);
  put(dir, 'in/.hidden', 'x');
  return dir;
}

describe('cases.mjs', () => {
  it('holds back the newest third of those with an answer, by number, and names the others alone', () => {
    const dir = eleven('hold'), before = theirs(dir);
    const said = cases(dir, 'hold', 'job', 'in', 'case 11');
    expect(said.split('\n')).toEqual(['case 1: first of 1', 'case 2: first of 2', 'case 3: a.txt', ...[4, 5, 6, 7].map(i => `case ${i}: first of ${i}`), 'case 11 (no answer yet): first of 11', '11 cases, 3 of them held back and not named here', '']);
    for (const held of ['case 8', 'case 9', 'case 10']) expect(`${said}${get(dir, `${FLOW}/cases.json`)}`).not.toContain(held);
    expect(differ(before, theirs(dir))).toEqual([]);
    expect(refused(dir, 'hold', 'job', 'in')).toContain('is there already');
    expect(refused(dir, 'hold', 'other', 'in', 'case 12')).toBe('not in in: case 12\n');
    put(dir, 'inbox/new.txt', 'waits in its own folder\n');
    expect(cases(dir, 'hold', 'third', 'in', 'inbox/new.txt')).toContain('11 cases, 3 of them held back');
  });

  it('finds cases whose answer bears the same name with another ending, and folders with a dot in theirs', () => {
    const dir = fresh('pairs');
    for (let i = 1; i <= 7; i++) { put(dir, `in/${i}.txt`, `asked ${i}\n`); if (i < 7) put(dir, `in/${i}.md`, `answer ${i}\n`); }
    expect(cases(dir, 'hold', 'job', 'in', '7.txt')).toBe('1.txt: asked 1; with 1.md\n2.txt: asked 2; with 2.md\n3.txt: asked 3; with 3.md\n4.txt: asked 4; with 4.md\n7.txt (no answer yet): asked 7\n7 cases, 2 of them held back and not named here\n');
    for (const v of ['v1.1', 'v1.2', 'v1.3']) put(dir, `past/${v}/a.txt`, 'x\n');
    expect(cases(dir, 'hold', 'other', 'past')).toContain('3 cases, 0 of them');
  });

  it('undoes a workflow without taking a container made for another since', () => {
    const dir = fresh('two flows');
    flow(dir);
    cases(dir, 'aside', 'job');
    put(dir, '.xp-engine/sandbox/Containerfile', 'ARG BASE\n');
    cases(dir, 'undo', 'job');
    expect(there(dir, '.xp-engine/sandbox/Containerfile')).toBe(true);
  });

  it('holds back none of fewer than five, and names the held-back ones once', () => {
    const few = letters('few');
    expect(cases(few, 'hold', 'small', 'mails', '03 Noor.txt')).toBe('01 Bettina.txt: is it warm; with 01 Bettina - answer.txt\n02 Ilse.txt: is the lake house free; with 02 Ilse - answer.txt\n03 Noor.txt (no answer yet): and in may\n3 cases, 0 of them held back and not named here\n');
    expect(refused(few, 'prove', 'small')).toBe('no case is held back on this computer\n');
    const dir = eleven('prove');
    cases(dir, 'hold', 'job', 'in', 'case 11');
    expect(cases(dir, 'prove', 'job')).toBe('in/case 8\nin/case 9\nin/case 10\n');
    expect(refused(dir, 'prove', 'job')).toBe('no case is held back on this computer\n');
  });

  it('keeps a taken run as a case that starts from the state before it, the answer left out', async () => {
    const dir = fresh('keep');
    gitHere(dir);
    flow(dir);
    put(dir, 'list.txt', 'old\n');
    put(dir, 'gone.txt', 'was here\n');
    put(dir, 'new one.md', 'the wish\n');
    commit(dir);
    const { copy } = await start(dir, 'new one.md');
    put(copy, 'list.txt', 'new\n');
    put(copy, 'made.txt', 'the answer\n');
    put(copy, 'left.txt', 'taken away later\n');
    ok(copy, 'rm', ['gone.txt']);
    land(copy);
    expect((await take(dir, copy)).err).toBe('');
    ok(dir, 'rm', ['left.txt']);
    const before = theirs(dir);
    expect(refused(dir, 'keep', '2026-12-22', copy)).toBe('no .xp-engine/workflows/2026-12-22\n');
    expect(there(dir, '.xp-engine/workflows/2026-12-22')).toBe(false);
    expect(cases(dir, 'keep', 'job', copy)).toBe('kept as the case "new one.md"\n');
    cases(dir, 'keep', 'job', copy);
    expect(differ(before, theirs(dir))).toEqual([]);
    expect((JSON.parse(get(dir, `${FLOW}/cases.json`)) as { cases: unknown[] }).cases).toHaveLength(1);
    const again = await call(dir, [FLOW, 'start', 'new one.md']);
    expect(again.err).toContain('plays the past case "new one.md" again');
    expect([get(again.copy, 'list.txt'), get(again.copy, 'gone.txt'), there(again.copy, 'made.txt'), get(again.copy, 'xp-run/in/new one.md')]).toEqual(['old\n', 'was here\n', false, 'the wish\n']);
  });

  it('lays the workflow and its container aside and puts them back exactly, a file added since gone, the yes to it still good', async () => {
    const dir = letters('undo');
    put(dir, '.xp-engine/sandbox/mounts', '# none\n');
    expect((await start(dir, 'mails/03 Noor.txt')).code).toBe(0);
    expect(refused(dir, 'undo', 'job')).toBe('nothing was laid aside\n');
    const before = snap(join(dir, '.xp-engine')), mine = theirs(dir);
    cases(dir, 'aside', 'job');
    put(dir, `${FLOW}/prompts/one.md`, 'Do it otherwise.\n');
    put(dir, `${FLOW}/gates/more`, '#!/bin/sh\n', 0o755);
    put(dir, '.xp-engine/sandbox/Containerfile', 'ARG BASE\n');
    expect((await call(dir, [FLOW, 'start', 'mails/03 Noor.txt'])).code).toBe(2);
    cases(dir, 'undo', 'job');
    const bare = (s: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(s).map(([f, v]) => [f, v.replace(/ \d+ (?=\S*$)/, ' ')]));
    expect(differ(bare(before), bare(snap(join(dir, '.xp-engine'))))).toEqual([]);
    expect(differ(mine, theirs(dir))).toEqual([]);
    expect((await call(dir, [FLOW, 'start', 'mails/03 Noor.txt'])).code).toBe(0);
    expect(refused(dir, 'aside', 'none')).toContain('no .xp-engine/workflows/none');
  });
});
