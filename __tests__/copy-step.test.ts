// `xp-engine-step <copy> <workflow>`: the one command a person allows for good, so it does nothing but a step of a workflow in a run's own copy.
import { expect, it } from 'vitest';
import { readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../src/cli.js';
import { call, commit, flow, FLOW, fresh, gitHere, put, run, start } from './helpers/copied.js';

const STEP = join(ROOT, 'bin/xp-engine-step');

it('takes a step in a copy from any folder, and refuses every other place and name', async () => {
  const dir = fresh('step it');
  gitHere(dir);
  put(dir, 'issue.md', 'x\n');
  flow(dir, {}, { sandbox: false, steps: [{ name: 'make', gate: 'echo x > made.txt' }, { name: 'last', gate: 'mkdir -p xp-run/done && mv "$BRIEF" xp-run/done/' }] });
  commit(dir);
  const { copy } = await start(dir, 'issue.md');
  const link = join(fresh('link'), 'copy');
  symlinkSync(dir, link);
  for (const args of [[dir, 'job'], [link, 'job'], [join(copy, '..'), 'job'], [join(copy, '.xp-engine'), 'job'], [copy, FLOW], [copy, '../workflows/job'], [copy, join(dir, FLOW)], [copy, 'hello'], [copy, ''], [copy], [copy, 'job', 'take']]) {
    expect(run('/', STEP, args), args.join(' ')).toMatchObject({ status: 2, stdout: '' });
  }
  expect(run('/', STEP, [copy, 'job'])).toMatchObject({ status: 0, stdout: expect.stringContaining('"done":true') as unknown });
});

it('halts at a last step that fails after it moved the brief: not finished, not taken, and done once it is mended', async () => {
  const dir = fresh('fails last');
  gitHere(dir);
  put(dir, 'issue.md', 'x\n');
  flow(dir, {}, { sandbox: false, steps: [{ name: 'make', gate: 'echo x > made.txt' }, { name: 'last', gate: 'mkdir -p xp-run/done && mv "$BRIEF" xp-run/done/ && test -e .git/mended' }] });
  commit(dir);
  const { copy } = await start(dir, 'issue.md');
  for (const _ of [1, 2]) expect(run('/', STEP, [copy, 'job']).stdout).toMatch(/"halt":"last/);
  expect((await call(dir, [FLOW, 'take', copy])).err).toContain('not finished');
  put(copy, '.git/mended', '');
  expect(run('/', STEP, [copy, 'job']).stdout).toContain('"done":true');
  expect((await call(dir, [FLOW, 'take', copy])).out).toBe('new made.txt\n');
});

it('never hands a step out again, nor takes its run, once work was left there without the lock', async () => {
  const dir = fresh('no lock');
  gitHere(dir);
  put(dir, 'issue.md', 'x\n');
  put(dir, 'src.txt', 'theirs\n');
  flow(dir, {}, { sandbox: false, steps: [{ name: 'one', prompt: 'prompts/one.md', agent: 'writer', reads: ['.'], writes: ['made.txt'], gate: 'true' }, { name: 'last', gate: 'mkdir -p xp-run/done && mv "$BRIEF" xp-run/done/' }] });
  commit(dir);
  const { copy } = await start(dir, 'issue.md');
  const step = (): string => run('/', STEP, [copy, 'job']).stdout;
  step();
  expect(step()).toContain('"halt":"one');
  // Nothing was written: the agent never started, and the step is handed out again.
  const again = JSON.parse(step().trim().split('\n').at(-1) as string) as { promptFile: string };
  expect(readFileSync(again.promptFile, 'utf-8')).toContain('You may write:');
  put(copy, 'src.txt', 'changed without the lock\n');
  for (const _ of [1, 2, 3]) expect(step()).toContain('"halt":"one');
  expect((await call(dir, [FLOW, 'take', copy])).err).toContain('not finished');
});

it('takes nothing of a run whose last step failed beside the part that moved the brief', async () => {
  const dir = fresh('parts');
  gitHere(dir);
  put(dir, 'issue.md', 'x\n');
  flow(dir, {}, { sandbox: false, steps: [{ name: 'make', gate: 'echo x > made.txt' }, { name: 'last', parts: [{ name: 'check', gate: 'false' }, { name: 'move', gate: 'sleep 1; mkdir -p xp-run/done && mv "$BRIEF" xp-run/done/' }] }] });
  commit(dir);
  const { copy } = await start(dir, 'issue.md');
  expect(run('/', STEP, [copy, 'job']).stdout).toContain('"halt":');
  expect((await call(dir, [FLOW, 'take', copy])).err).toContain('not finished');
  expect((await call(dir, [FLOW, 'start'])).out).toContain(copy);
});
