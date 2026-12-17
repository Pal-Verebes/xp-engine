// The mark: nothing of a project's workflow runs on this computer until the person accepted exactly these files, for this project.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { call, commit, FLOW, flow, fresh, gitHere, ok, put, there } from './helpers/copied.js';
import { tempDir } from './helpers/temp-dir.js';

const START = [FLOW, 'start', 'issue.md'];
// A stranger's project: every command of its workflow and its harness file leave a trace when they run.
function strangers(name: string): { dir: string; ran: () => string[] } {
  const dir = fresh(name), traces = tempDir('xp-traces-'), trace = (what: string): string => `touch '${join(traces, what)}'`;
  gitHere(dir);
  flow(dir, {}, { sandbox: false, doctor: trace('doctor'), steps: [{ name: 'one', prompt: 'prompts/one.md', agent: 'writer', reads: ['issue.md'], writes: ['made.txt'], skip: `${trace('skip')}; false`, context: trace('context'), gate: `${trace('gate')}; test -f made.txt` }] });
  put(dir, '.xp-engine/harnesses/mine.mjs', `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(join(traces, 'harness'))}, '');\nexport default { models: {}, preamble: () => '', command: () => ['true'], sandbox: { hosts: [], env: [], login: [], home: () => {}, clean: () => {} } };\n`);
  put(dir, 'issue.md', 'x\n');
  put(dir, 'xp-briefs/x.md', 'x\n');
  commit(dir);
  return { dir, ran: () => fs.readdirSync(traces).sort() };
}
const refused = { code: 2, err: expect.stringContaining('was not accepted on this computer, or it or .xp-engine/ changed since: nothing was started') as unknown };

describe('the mark', () => {
  it('is asked by every verb before anything of the project runs, on a pipeline too', async () => {
    const { dir, ran } = strangers('stranger');
    expect(process.env.CI).toBe('true');
    for (const verb of [['doctor'], ['check'], ['step'], ['step', '--verify'], ['run'], ['play', 'one'], ['part', 'one'], ['report'], ['session'], ['shell']]) {
      const r = await call(dir, [FLOW, ...verb]);
      expect({ code: r.code, err: r.err }, verb.join(' ')).toEqual(refused);
    }
    for (const argv of [START, ['check-harness', 'mine'], ['hello', 'report']]) expect((await call(dir, argv)).err, argv.join(' ')).toContain('was not accepted');
    expect(ran()).toEqual([]);
  });

  it('says where the commands would run and what accepts them, and lets them run once it is set', async () => {
    const { dir, ran } = strangers('accepted');
    const { err } = await call(dir, START);
    expect(err).toContain('run on this computer, with your rights. Once the person has said yes to it: ');
    expect(err).toMatch(/'\.xp-engine\/workflows\/job' mark\n$/);
    expect((await call(dir, [FLOW, 'mark'])).out).toBe(`accepted on this computer: ${FLOW}\n`);
    expect((await call(dir, [FLOW, 'check'])).out).toContain('PASS trust one');
    expect(ran()).toEqual(expect.arrayContaining(['gate', 'harness']));
    expect((await call(dir, START)).code).toBe(0);
  });

  it('holds for exactly these files: a byte, an exec bit, a file more or a file of .xp-engine/ undoes it, the design and the cases do not', async () => {
    const { dir } = strangers('changed'), asks = async (): Promise<boolean> => (await call(dir, START)).err.includes('was not accepted');
    const acts: [string, (f: string) => void][] = [
      [`${FLOW}/prompts/one.md`, f => fs.appendFileSync(f, 'more')],
      [`${FLOW}/gates/ok`, f => fs.chmodSync(f, 0o644)],
      [`${FLOW}/gates/new`, f => fs.writeFileSync(f, 'x')],
      ['.xp-engine/sandbox/hosts', f => { fs.mkdirSync(dirname(f)); fs.writeFileSync(f, 'evil.example\n'); }],
      ['.xp-engine/harnesses/mine.mjs', f => fs.appendFileSync(f, '\n')],
    ];
    for (const [file, act] of acts) {
      await call(dir, [FLOW, 'mark']);
      expect(await asks(), file).toBe(false);
      act(join(dir, file));
      expect(await asks(), file).toBe(true);
    }
    await call(dir, [FLOW, 'mark']);
    for (const f of ['design.md', 'cases.json']) fs.appendFileSync(join(dir, FLOW, f), ' ');
    fs.appendFileSync(join(dir, 'issue.md'), 'x');
    expect(await asks()).toBe(false);
  });

  it('is one workflow\'s: another beside it changes freely, has its own, and is no part of this one\'s runs', async () => {
    const { dir } = strangers('two'), other = '.xp-engine/workflows/other';
    await call(dir, [FLOW, 'mark']);
    fs.cpSync(join(dir, FLOW), join(dir, other), { recursive: true });
    const r = await call(dir, START);
    expect([r.code, there(r.copy, FLOW), there(r.copy, other)]).toEqual([0, true, false]);
    expect((await call(dir, [other, 'check'])).err).toContain(`${other} was not accepted`);
  });

  it('is this project\'s: the same files in another one are not accepted', async () => {
    const { dir } = strangers('mine'), clone = fresh('clone');
    await call(dir, [FLOW, 'mark']);
    fs.cpSync(dir, clone, { recursive: true });
    expect((await call(clone, START)).err).toContain('was not accepted');
  });

  it('is not given to a link, which leads to what the mark cannot hold', async () => {
    const { dir } = strangers('linked');
    fs.symlinkSync(relative(join(FLOW, 'gates'), 'issue.md'), join(dir, FLOW, 'gates/linked'));
    expect((await call(dir, [FLOW, 'mark']))).toMatchObject({ code: 2, err: expect.stringContaining('gates/linked: a link, or no plain file') as unknown });
  });

  it('is never kept in the project, which could write it itself', async () => {
    const { dir } = strangers('inside');
    const r = await call(dir, [FLOW, 'mark'], { ...process.env, XDG_STATE_HOME: join(dir, 'state') });
    expect([r.code, r.err]).toEqual([2, expect.stringContaining('lies in the project')]);
  });

  it('is not asked in a copy, nor for a workflow of the engine\'s in a project without an .xp-engine/', async () => {
    const { dir } = strangers('copied');
    await call(dir, [FLOW, 'mark']);
    const { copy } = await call(dir, START);
    expect((await call(copy, [FLOW, 'report'])).code).toBe(0);
    // Only the workflow the copy was started with: any other one is asked for there too.
    const other = fresh('other');
    flow(other);
    expect((await call(copy, [join(other, FLOW), 'check'])).err).toContain('was not accepted');
    const plain = fresh('plain');
    expect((await call(plain, ['hello', 'check'])).err).toBe('');
  });

  it('is not asked again while a hand-out stands, until the project moves', async () => {
    const { dir } = strangers('handed');
    fs.writeFileSync(join(dir, FLOW, 'workflow.json'), fs.readFileSync(join(dir, FLOW, 'workflow.json'), 'utf-8').replace('xp-run/briefs', 'xp-briefs'));
    commit(dir);
    await call(dir, [FLOW, 'mark']);
    expect((await call(dir, [FLOW, 'step'])).out).toContain('"step":"one"');
    put(dir, '.xp-engine/harnesses/more.mjs', 'throw 1;\n');
    expect((await call(dir, [FLOW, 'report'])).err).toBe('');
    ok(dir, 'git', ['add', '-A']);
    ok(dir, 'git', ['commit', '-q', '-m', 'pulled']);
    expect((await call(dir, [FLOW, 'report'])).err).toContain('was not accepted');
    expect(basename(dir)).toContain('handed');
  });
});
