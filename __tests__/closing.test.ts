// How a run in a copy ends: figures and paths on the line a session reads, the words of an agent or a check in files a person opens.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ROOT } from '../src/cli.js';
import { appendRow } from '../src/history.js';
import { call, commit, flow, FLOW, fresh, gitHere, put, run, start, type Said } from './helpers/copied.js';

// A project whose second step stops until its file is there, and whose last step leaves a note.
async function stopped(name: string, note = 'mkdir -p xp-run/done/x && echo "SAID BY AN AGENT" > xp-run/done/x/note.md && '): Promise<{ copy: string; said: Said }> {
  const dir = fresh(name);
  gitHere(dir);
  put(dir, 'issue.md', 'x\n');
  flow(dir, {}, { sandbox: false, steps: [
    { name: 'begin', gate: 'echo 1 > one.txt' },
    { name: 'wait', gate: 'echo "SAID BY A CHECK"; test -f mended.txt' },
    { name: 'last', gate: `${note}mkdir -p xp-run/done && mv "$BRIEF" xp-run/done/` },
  ] });
  commit(dir);
  const { copy } = await start(dir, 'issue.md');
  return { copy, said: await call(copy, [FLOW, 'step']) };
}
const line = (s: Said): Record<string, string> => JSON.parse(s.out) as Record<string, string>;

describe('a run in its copy', () => {
  it('stops with the step, the figures and a path; the file says why and where to mend it, and the run goes on', async () => {
    const { copy, said } = await stopped('halted'), file = join(dirname(copy), 'halt.txt');
    expect(said.code).toBe(1);
    expect(line(said)).toEqual({ halt: 'wait', say: `Stopped at "wait": steps done 1, tries 1, minutes 1, tokens 0. Why, and what to do: ${file}` });
    const text = readFileSync(file, 'utf-8');
    expect(text).toContain('SAID BY A CHECK');
    expect(text).toContain(`The files of this run are in ${copy}: mend them there, then let it go on.`);
    put(copy, 'mended.txt', 'x\n');
    const done = await call(copy, [FLOW, 'run']);
    expect(done.code).toBe(0);
    expect(line(done)).toEqual({ done: true, say: `Finished: steps done 3, tries 3, minutes 1, tokens 0. Result: ${join(copy, 'mended.txt')}, ${join(copy, 'one.txt')}. What its agents noted, open points too: ${join(copy, 'xp-run/done/x/note.md')}` });
  });

  it('says in a person\'s words where to mend a part that stopped, not in the engine\'s', async () => {
    const dir = fresh('part');
    gitHere(dir);
    put(dir, 'issue.md', 'x\n');
    flow(dir, {}, { sandbox: false, steps: [{ name: 'both', parts: [{ name: 'a', gate: 'echo why; false' }, { name: 'b', gate: 'true' }] }] });
    commit(dir);
    const { copy } = await start(dir, 'issue.md');
    // The built command: a part's gate is a process of its own, started as this one was.
    expect(run(copy, join(ROOT, 'bin/xp-engine'), [FLOW, 'step']).status).toBe(1);
    expect(readFileSync(join(dirname(copy), 'halt.txt'), 'utf-8')).toBe(`both/a FAIL: a: why\n\nThe files of this run are in ${copy}: mend them there, then let it go on.\n`);
  });

  it('names no note where none was left, and counts the failed tries', async () => {
    const { copy } = await stopped('plain', '');
    put(copy, 'mended.txt', 'x\n');
    appendRow(copy, 'wait', 'FAIL', 'x: no');
    for (let i = 0; i < 12; i++) put(copy, `many/${i + 10}.txt`, 'x\n');
    expect(line(await call(copy, [FLOW, 'step'])).say).toMatch(/^Finished: steps done 3, tries 4, minutes 1, tokens 0\. Result: \S+many\/10\.txt, .*many\/19\.txt and 4 more\.$/);
  });

  it('keeps the plain line in a checkout that is no copy', async () => {
    const dir = fresh('checkout');
    gitHere(dir);
    flow(dir, {}, { sandbox: false, briefs: 'briefs', steps: [{ name: 'wait', gate: 'echo why; false' }] });
    put(dir, 'briefs/a.md', 'x\n');
    commit(dir);
    await call(dir, [FLOW, 'mark']);
    expect(line(await call(dir, [FLOW, 'step']))).toEqual({ halt: expect.stringContaining('why') as unknown });
  });
});
