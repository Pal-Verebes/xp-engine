// A run's own copy: what of the project enters it, that nothing of the original moves, what `take` lays back, and what stays after.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { ROOT } from '../src/cli.js';
import { drive } from '../src/step.js';
import { folderWorkflow } from '../src/folder.js';
import { ANSWER, call, commit, differ, ended, FLOW, flow, fresh, get, gitHere, land, letters, linkProject, nodeProject, ok, put, run, snap, start, STEPS, take, there, unsaved, walk, type Said } from './helpers/copied.js';
import { edit as edited, fenced } from './helpers/fenced.js';

let INPUT: string;
beforeEach(() => { const d = fresh('input'); put(d, 'input.txt', 'what came in\n'); INPUT = join(d, 'input.txt'); });
async function began(dir: string, what = INPUT, env?: NodeJS.ProcessEnv): Promise<Said> {
  const r = await start(dir, what, env);
  expect([r.code, r.out.split('\n').length]).toEqual([0, 2]);
  return r;
}
const swap = (root: string, file: string, from: string, to: string): void => { expect(get(root, file)).toContain(from); fs.writeFileSync(join(root, file), get(root, file).replace(from, to)); };
const everything = (copy: string): string => ok(copy, 'git', ['log', '-p', '--all', '--text', '--format=%B']) + ok(copy, 'git', ['cat-file', '--batch-all-objects', '--batch', '--buffer']);

describe('start', () => {
  it('copies the project, never the workflows folder it was called from', async () => {
    const dir = nodeProject('inner'), inner = join(dir, '.xp-engine/workflows');
    await call(inner, ['job', 'mark']);
    const r = await call(inner, ['job', 'start', INPUT]);
    expect(r.code).toBe(0);
    expect(get(r.copy, 'packages/price/index.js')).toContain('a + b');
  });

  it('makes a copy whose own tests see a break in it, the original as it was', async () => {
    const dir = nodeProject('node'), was = snap(dir), { copy } = await began(dir);
    expect(run(copy, process.execPath, ['--test']).status).toBe(0);
    swap(copy, 'packages/price/index.js', 'a + b', 'a - b');
    expect(run(copy, process.execPath, ['--test']).status).not.toBe(0);
    expect(differ(was, snap(dir))).toEqual([]);
  });

  it('keeps a link inside the project, leaves out one that leaves it by name, and writes through none', async () => {
    const { dir, out } = linkProject('links'), was = snap(dir), theirs = snap(out), r = await began(dir);
    for (const l of ['inside', 'absolute', 'out-and-back', 'absolute-folder/data.txt']) expect(get(r.copy, l), l).toBe(get(dir, 'real/data.txt'));
    for (const l of ['leaves', 'leaves-folder']) { expect(there(r.copy, l), l).toBe(false); expect(r.err).toMatch(new RegExp(`${l} \\(a link out`)); }
    for (const f of walk(r.copy).filter(f => !f.startsWith('.git/'))) if (fs.statSync(join(r.copy, f), { throwIfNoEntry: false })?.isFile()) fs.appendFileSync(join(r.copy, f), 'x');
    expect([...differ(was, snap(dir)), ...differ(theirs, snap(out))]).toEqual([]);
  });

  it('leaves the original alone when every file of the copy is overwritten, the installed ones too', async () => {
    const dir = nodeProject('node2'), was = snap(dir), { copy } = await began(dir);
    for (const f of walk(copy).filter(f => !f.startsWith('.git/') && fs.statSync(join(copy, f)).isFile())) fs.appendFileSync(join(copy, f), 'x');
    expect(differ(was, snap(dir))).toEqual([]);
  });

  it('takes the unsaved work along, and names what git ignores and leaves it', async () => {
    const dir = nodeProject('node3'), r = await began(dir);
    expect(get(r.copy, 'packages/price/index.js')).toMatch(/mine, unsaved/);
    expect(get(r.copy, 'new of mine.txt') + get(r.copy, 'staged.txt')).toBe('new\nstaged\n');
    expect([there(r.copy, 'secret.env'), there(r.copy, 'node_modules/price')]).toEqual([false, true]);
    expect(r.err).toContain('left out: secret.env');
    expect(fs.statSync(join(r.copy, 'packages/price/index.js')).mode & 0o777).toBe(0o755);
    expect(ok(r.copy, 'git', ['ls-files'])).not.toContain('node_modules');
    expect(ok(r.copy, 'git', ['status', '--porcelain'])).toBe('');
  });

  it('lays the ignored files the container\'s mounts name, out of the history; one not installed stops it', async () => {
    const dir = nodeProject('needs');
    put(dir, 'lang/a.log', 'built\n');
    put(dir, 'b.log', 'no\n');
    put(dir, '.xp-engine/sandbox/mounts', 'node_modules\nlang/a.log\n');
    const r = await began(dir);
    expect([get(r.copy, 'lang/a.log'), there(r.copy, 'b.log')]).toEqual(['built\n', false]);
    expect(r.err.split('\n')[0]).toBe('left out: b.log, lang/, secret.env');
    // Ignored by a file the copy does not get: no step commits it all the same.
    put(dir, 'kit/x', 'built\n');
    fs.appendFileSync(join(dir, '.git/info/exclude'), 'kit/\n');
    put(dir, '.xp-engine/sandbox/mounts', 'kit\n');
    const own = await began(dir);
    land(own.copy);
    expect([get(own.copy, 'kit/x'), ok(own.copy, 'git', ['ls-files', 'kit']), ok(r.copy, 'git', ['ls-files', 'lang'])]).toEqual(['built\n', '', '']);
    put(dir, '.xp-engine/sandbox/mounts', 'vendor\n');
    expect((await start(dir, INPUT)).err).toContain('mounts names vendor, which is not in the project: install it first');
  });

  it('keeps of an installed folder\'s links those inside, none that leaves the project', async () => {
    const dir = nodeProject('installed'), out = fresh('installed-outside'), at = (f: string): string => join(dir, 'node_modules', f);
    put(out, 'lib/index.js', 'x\n');
    put(out, 'tool', '#!/bin/sh\necho tool\n', 0o755);
    fs.symlinkSync(join(dir, 'packages/price'), at('absolute'));
    fs.symlinkSync(join(out, 'lib'), at('linked'));
    fs.symlinkSync(relative(dirname(at('tool')), join(out, 'tool')), at('tool'));
    fs.symlinkSync('../packages/price', at('relative'));
    const was = snap(out), r = await began(dir);
    fs.appendFileSync(join(r.copy, 'node_modules/absolute/index.js'), '// in the copy\n');
    expect(get(r.copy, 'packages/price/index.js')).toMatch(/in the copy/);
    expect(get(dir, 'packages/price/index.js')).not.toMatch(/in the copy/);
    expect(fs.readlinkSync(join(r.copy, 'node_modules/relative'))).toBe('../packages/price');
    for (const f of ['node_modules/linked', 'node_modules/tool']) {
      expect(there(r.copy, f)).toBe(false);
      expect(r.err).toContain(`${f} (a link`);
    }
    expect(differ(was, snap(out))).toEqual([]);
  });

  it('takes a deletion, a tracked file git ignores, odd names and a repository inside as they are, and lays them back', async () => {
    const dir = fresh('odd');
    gitHere(dir);
    for (const [f, text] of [['.gitignore', 'kept.log\n'], ['kept.log', 'tracked though ignored\n'], ['gone.txt', 'x\n'], ['a [b]*\nc é.txt', 'odd\n']]) put(dir, f, text);
    ok(dir, 'git', ['add', '-f', 'kept.log']);
    flow(dir);
    commit(dir);
    fs.rmSync(join(dir, 'gone.txt'));
    put(dir, 'lib/code.txt', 'inner\n');
    gitHere(join(dir, 'lib'));
    commit(join(dir, 'lib'));
    const { copy } = await began(dir);
    expect(there(copy, 'gone.txt')).toBe(false);
    expect(get(copy, 'a [b]*\nc é.txt') + get(copy, 'lib/code.txt')).toBe('odd\ninner\n');
    fs.appendFileSync(join(copy, 'kept.log'), 'changed\n');
    fs.appendFileSync(join(copy, 'lib/code.txt'), 'changed\n');
    land(copy);
    expect((await take(dir, copy)).err).toBe('');
    expect(get(dir, 'kept.log') + get(dir, 'lib/code.txt')).toBe('tracked though ignored\nchanged\ninner\nchanged\n');
  });

  it('runs a folder without git, its hidden files and the workflow\'s design and cases out of the copy and its history', async () => {
    const dir = letters('letters'), installed = ['node_modules', 'venv', '__pycache__'];
    for (const d of installed) put(dir, `tool/${d}/x`, 'x');
    const was = snap(dir), r = await began(dir, 'mails/03 Noor.txt');
    expect(installed.filter(d => there(r.copy, `tool/${d}`))).toEqual([]);
    expect(differ(was, snap(dir))).toEqual([]);
    expect([there(r.copy, '.git'), there(dir, '.git')]).toEqual([true, false]);
    expect(everything(r.copy)).not.toMatch(/hunter2|THE DESIGN/);
    expect(r.err).toContain('.env');
    for (const f of ['design.md', 'cases.json', 'cases']) expect(there(r.copy, `${FLOW}/${f}`), f).toBe(false);
    expect(there(r.copy, `${FLOW}/gates/ok`)).toBe(true);
  });

  // A build tool compares times: a copy of its output must not look older or newer than its source.
  it('keeps each file\'s time', async () => {
    const dir = nodeProject('times'), old = new Date('2020-02-03T04:05:06Z');
    for (const f of ['shop.test.js', 'node_modules/.built']) { put(dir, f, 'x\n'); fs.utimesSync(join(dir, f), old, old); }
    const { copy } = await began(dir);
    for (const f of ['shop.test.js', 'node_modules/.built']) expect(fs.statSync(join(copy, f)).mtime, f).toEqual(old);
  });

  it('brings no log of an earlier engine run along', async () => {
    const dir = nodeProject('logs');
    put(dir, '.xp/.gate-history', 'old\n');
    ok(dir, 'git', ['add', '-A']);
    expect(there((await began(dir)).copy, '.xp')).toBe(false);
  });

  it('refuses a project with files of its own where a run keeps its, an input a command could take for an option, and a step with a shell', async () => {
    const dir = nodeProject('own-in'), odd = fresh('odd-input');
    for (const name of ['-rf.txt', '.hidden', '...md']) { put(odd, name, 'x'); expect((await start(dir, join(odd, name))).err, name).toContain('starts with no dot or dash'); }
    flow(dir, {}, { steps: [{ name: 'one', prompt: 'prompts/one.md', gate: 'ok' }, STEPS[1]] });
    expect((await start(dir, INPUT)).err).toContain('"one": its agent has a shell');
    flow(dir);
    const away = fresh('away');
    flow(away);
    expect((await call(dir, [join(away, FLOW), 'start', INPUT])).err).toContain('lies outside the project: move it to .xp-engine/workflows/');
    put(dir, 'xp-run/theirs.txt', 'x\n');
    expect((await start(dir, INPUT)).err).toContain('xp-run/');
  });

  it('refuses the home, what holds it, a folder inside a larger repository and a copy; nothing is left behind', async () => {
    const home = join(fresh('a-home'), 'me'), up = dirname(home), big = nodeProject('big'), { copy } = await began(nodeProject('small'));
    put(home, 'x.txt', 'x\n');
    for (const d of [home, up, join(big, 'packages/price')]) flow(d);
    const runs = join(process.env.XDG_CACHE_HOME as string, 'xp/runs'), had = fs.readdirSync(runs).length, env = { ...process.env, HOME: home };
    for (const [dir, says] of [[home, 'whole home'], [up, 'whole home'], [join(big, 'packages/price'), 'inside a larger project'], [copy, 'own copy']]) {
      const r = await start(dir, INPUT, env);
      expect([r.code, r.err], dir).toEqual([2, expect.stringContaining(says)]);
    }
    expect((await start(big, 'nowhere.txt', env)).err).toContain('no file and no case');
    expect(fs.readdirSync(runs)).toHaveLength(had);
    put(home, 'letters/a.txt', 'a\n');
    flow(join(home, 'letters'));
    expect((await start(join(home, 'letters'), INPUT, env)).code).toBe(0);
  });

  it('asks before it copies more than 500 MB', async () => {
    const dir = nodeProject('large');
    fs.writeFileSync(join(dir, 'photo.raw'), '');
    fs.truncateSync(join(dir, 'photo.raw'), 600e6);
    const runs = join(process.env.XDG_CACHE_HOME as string, 'xp/runs'), had = fs.readdirSync(runs).length, r = await start(dir, INPUT);
    expect(fs.readdirSync(runs)).toHaveLength(had);
    expect([r.code, r.err]).toEqual([2, expect.stringMatching(/600 MB to copy: `--large`/)]);
    expect((await call(dir, [FLOW, 'start', INPUT, '--large'])).code).toBe(0);
  });

  it('lays an input of any bytes whole, under its own name, and a brief that points to it', async () => {
    const dir = nodeProject('binary'), away = fresh('downloads'), bytes = Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(5000)]);
    for (const f of ['Rechnung März.pdf', 'list 1.xlsx']) {
      put(away, f, bytes);
      const { copy } = await began(dir, join(away, f));
      expect(fs.readFileSync(join(copy, 'xp-run/in', f)).equals(bytes)).toBe(true);
      expect(get(copy, `xp-run/briefs/${f.slice(0, f.lastIndexOf('.'))}.md`)).toContain(`xp-run/in/${f}`);
      expect(ok(copy, 'git', ['status', '--porcelain'])).toBe('');
    }
  });
});

describe('a past case', () => {
  it('starts from the state before it, its answer nowhere, and is never taken', async () => {
    const dir = letters('letters2'), was = snap(dir), { copy } = await began(dir, 'ilse');
    expect(differ(was, snap(dir))).toEqual([]);
    expect(everything(copy)).not.toContain(ANSWER);
    expect(fs.readdirSync(join(copy, 'mails')).sort()).toEqual(['01 Bettina - answer.txt', '01 Bettina.txt', '02 Ilse.txt']);
    expect(get(copy, 'bookings.csv')).toBe('nobody yet\n');
    expect(get(copy, 'xp-run/in/02 Ilse.txt')).toBe(get(dir, 'mails/02 Ilse.txt'));
    expect((await take(dir, copy)).err).toContain('nothing to take');
  });

  it('is that case also when started by its file, and says so; the project\'s own file of a kept one is new work', async () => {
    const dir = letters('letters4'), { copy, err } = await began(dir, 'mails/02 Ilse.txt');
    expect(everything(copy)).not.toContain(ANSWER);
    expect(err).toContain('the past case "ilse"');
    put(dir, `${FLOW}/cases/kept.txt`, 'kept\n');
    put(dir, 'cases/kept.txt', 'mine\n');
    put(dir, `${FLOW}/cases.json`, JSON.stringify({ cases: [{ name: 'kept', input: 'cases/kept.txt' }] }));
    expect((await began(dir, 'cases/kept.txt')).err).not.toContain('the past case');
    expect((await began(dir, 'kept')).err).toContain('the past case "kept"');
    put(dir, `${FLOW}/cases.json`, JSON.stringify({ cases: [{ name: 'half written' }] }));
    await began(dir, 'cases/kept.txt');
  });

  it('stops on a file it leaves out that is not there: a wrong list would leak', async () => {
    const dir = letters('letters3');
    swap(dir, `${FLOW}/cases.json`, 'mails/03 Noor.txt"]', 'mails/03 Nor.txt"]');
    expect((await start(dir, 'ilse')).err).toContain('03 Nor.txt');
  });

  it('lays files of then over those of now: an old state without the fix, gone nowhere else', async () => {
    const dir = nodeProject('node4'), was = get(dir, 'packages/price/index.js');
    put(dir, 'packages/price/index.js', 'export const total = (a, b) => b + a; // THE TRUE FIX\n');
    put(dir, 'packages/price/added.js', '// THE TRUE FIX too\n');
    put(dir, 'issue.md', 'it adds wrongly\n');
    put(dir, `${FLOW}/cases/index.js`, was);
    put(dir, `${FLOW}/cases.json`, JSON.stringify({ cases: [{ name: 'fix', input: 'issue.md', before: { without: ['packages/price/added.js'], with: { 'packages/price/index.js': 'cases/index.js' } } }] }));
    commit(dir);
    const { copy } = await began(dir, 'fix');
    expect(everything(copy)).not.toContain('TRUE FIX');
    expect(get(copy, 'packages/price/index.js')).toBe(was);
    expect(run(copy, process.execPath, ['--test']).status).toBe(0);
  });
});

// A run's changes of every kind, landed in two steps, the second in places that are never laid back.
async function changed(name: string): Promise<{ dir: string; copy: string }> {
  const dir = nodeProject(name);
  put(dir, 'old.txt', 'old\n');
  put(dir, 'tool.sh', '#!/bin/sh\n', 0o644);
  put(dir, 'private.txt', 'p\n', 0o600);
  put(dir, 'crlf.txt', 'a\r\nb\r\n');
  commit(dir);
  unsaved(dir, 'packages/price/index.js');
  const { copy } = await began(dir);
  swap(copy, 'packages/price/index.js', 'a + b', 'b + a');
  fs.appendFileSync(join(copy, 'private.txt'), 'more\n');
  fs.appendFileSync(join(copy, 'crlf.txt'), 'c\r\n');
  fs.chmodSync(join(copy, 'tool.sh'), 0o755);
  put(copy, 'made/by run.sh', '#!/bin/sh\n', 0o755);
  put(copy, 'made/note.md', 'n\n');
  fs.rmSync(join(copy, 'old.txt'));
  land(copy);
  for (const f of ['.xp/log', 'xp-run/briefs/more.md', 'xp-run/in/more.txt', 'xp-run/done/x.md', '.xp-engine/sandbox/Containerfile', `${FLOW}/gates/ok`]) put(copy, f, 'never\n');
  land(copy);
  return { dir, copy };
}

describe('take', () => {
  it('lays the changed, new and deleted files with their modes, nothing else, and keeps the copy whole: the paths the run named still lead somewhere', async () => {
    const { dir, copy } = await changed('take'), was = snap(dir), r = await take(dir, copy);
    expect(r.err).toBe('');
    const now = snap(dir), files = differ(was, now).filter(f => f !== '.' && !now[f]?.startsWith('4'));
    expect(files.sort()).toEqual(['crlf.txt', 'made/by run.sh', 'made/note.md', 'old.txt', 'packages/price/index.js', 'private.txt', 'tool.sh']);
    expect(r.out.trim().split('\n').sort()).toEqual(['changed crlf.txt', 'changed packages/price/index.js', 'changed private.txt', 'changed tool.sh', 'deleted old.txt', 'new made/by run.sh', 'new made/note.md']);
    expect(['tool.sh', 'made/by run.sh', 'made/note.md', 'private.txt'].map(f => (fs.statSync(join(dir, f)).mode & 0o777).toString(8))).toEqual(['755', '755', '644', '600']);
    expect(get(dir, 'crlf.txt')).toBe('a\r\nb\r\nc\r\n');
    expect(get(dir, 'packages/price/index.js')).toMatch(/b \+ a;\n\/\/ mine, unsaved/);
    expect(differ(was, now).filter(f => f.startsWith('.git'))).toEqual([]);
    expect(get(copy, 'packages/price/index.js')).toBe(get(dir, 'packages/price/index.js'));
    expect((await take(dir, copy)).code).toBe(0);
    expect(differ(now, snap(dir)).filter(f => fs.lstatSync(join(dir, f)).isFile() && now[f].split(' ').at(-1) !== snap(dir)[f].split(' ').at(-1))).toEqual([]);
  });

  it('refuses by name what the person changed meanwhile, and lays nothing', async () => {
    const acts: [string, (d: string) => void][] = [
      ['private.txt', d => fs.appendFileSync(join(d, 'private.txt'), 'mine\n')],
      ['packages/price/index.js', d => fs.appendFileSync(join(d, 'packages/price/index.js'), '// unsaved and changed again\n')],
      ['made/note.md', d => put(d, 'made/note.md', 'mine\n')],
      ['old.txt', d => fs.appendFileSync(join(d, 'old.txt'), 'mine\n')],
      ['private.txt', d => fs.rmSync(join(d, 'private.txt'))],
    ];
    for (const [i, [file, act]] of acts.entries()) {
      const { dir, copy } = await changed(`take-${i}`);
      act(dir);
      const was = snap(dir), r = await take(dir, copy);
      expect([r.code, r.err], file).toEqual([2, expect.stringContaining(`${file} (changed meanwhile)`)]);
      expect(differ(was, snap(dir)), file).toEqual([]);
      expect(there(copy, 'made/note.md')).toBe(true);
    }
  });

  it('writes through no link, and lays none the run made', async () => {
    const { dir, out } = linkProject('take-links'), { copy } = await began(dir);
    put(copy, 'made/x.txt', 'x\n');
    fs.rmSync(join(copy, 'inside'));
    put(copy, 'inside', 'no link any more\n');
    fs.symlinkSync('/etc/passwd', join(copy, 'planted'));
    land(copy);
    fs.symlinkSync(out, join(dir, 'made'));
    const was = snap(dir), theirs = snap(out), r = await take(dir, copy);
    expect(r.code).toBe(2);
    for (const f of ['made/x.txt (a link)', 'inside (a link)', 'planted (the run made a link)']) expect(r.err).toContain(f);
    expect([...differ(was, snap(dir)), ...differ(theirs, snap(out))]).toEqual([]);
  });

  it('leaves no half file where one cannot be laid', async () => {
    const dir = nodeProject('half'), { copy } = await began(dir);
    put(copy, 'shop.test.js', 'other\n');
    land(copy);
    const was = get(dir, 'shop.test.js'), full = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('ENOSPC'); });
    try { expect((await take(dir, copy)).err).toContain('ENOSPC'); } finally { full.mockRestore(); }
    expect([get(dir, 'shop.test.js'), fs.readdirSync(dir).filter(f => f.startsWith('.half-'))]).toEqual([was, []]);
    expect((await take(dir, copy)).out).toBe('changed shop.test.js\n');
  });

  it('takes only a finished run\'s copy, and only of this project', async () => {
    const { copy } = await began(nodeProject('theirs')), dir = nodeProject('mine'), own = (await began(dir)).copy;
    expect((await call(dir, [FLOW, 'take', own])).err).toContain('this run is not finished');
    expect(there(own, 'shop.test.js')).toBe(true);
    expect((await take(dir, copy)).err).toContain('this copy is of');
    expect((await take(dir, '/tmp')).err).toContain('no run\'s copy is there');
    expect((await call(dir, [FLOW, 'drop', dir])).err).toContain('no run\'s copy is there');
  });
});

describe('a run in its copy', () => {
  const play = (copy: string) => (_l: string, prompt: string): void => {
    const agent = fenced(copy, prompt);
    expect(edited(agent, join(copy, 'xp-run/in/input.txt'), 'mine')).toContain('no step changes it');
    expect(agent('Read', { file_path: join(copy, 'xp-run/in/input.txt') })).toBe('');
    expect(edited(agent, join(copy, 'made.txt'), 'made\n')).toBe('');
  };

  it('finds its brief, changes no input, and lands step by step until it is done', async () => {
    const dir = nodeProject('whole');
    flow(dir, {}, { sandbox: false, briefs: 'elsewhere' });
    const { copy } = await began(dir);
    const w = folderWorkflow(join(copy, FLOW), { agent: 'xp-engine:agent', checkout: copy });
    expect(await drive(w, copy, play(copy))).toEqual({ done: true });
    expect(ok(copy, 'git', ['log', '--format=%an %s'])).toBe('t job [input]: last\nt job [input]: one\nxp-engine start\n');
    expect((await take(dir, copy)).out).toBe('new made.txt\n');
  });

  it('is named while it is not finished, gone a week after it is, its history for that week, others never touched', async () => {
    const dir = nodeProject('weeks'), old = (copy: string): void => fs.utimesSync(join(dirname(copy), 'run.json'), new Date(0), new Date(0));
    const [stopped, done, recent, theirs] = [await began(dir), await began(dir), await began(dir), await began(nodeProject('weeks-other'))].map(r => r.copy);
    for (const c of [done, recent, theirs]) ended(c);
    for (const c of [stopped, done, theirs]) old(c);
    const killed = join(dirname(dirname(done)), 'weeks-killed');
    fs.mkdirSync(killed);
    fs.utimesSync(killed, new Date(0), new Date(0));
    const r = await call(dir, [FLOW, 'start']);
    expect([r.code, r.out]).toEqual([0, `not finished, can go on: ${stopped} (job on input.txt)\n`]);
    expect([stopped, done, recent, theirs].map(c => fs.existsSync(dirname(c)))).toEqual([true, false, true, true]);
    expect(fs.existsSync(killed)).toBe(false);
    const next = await start(dir, INPUT);
    expect(next.out.split('\n').length, 'stdout is the path alone: `$(start … | tail -1)` is the copy too').toBe(2);
    expect(next.err).toContain(`not finished, can go on: ${stopped}`);
    expect((await call(dir, [FLOW, 'drop', stopped])).code).toBe(0);
    expect(fs.readdirSync(stopped)).toEqual(['.git']);
  });
});

// The person's and the project's git settings, each a program that leaves a mark when it runs.
function hostile(name: string): { dir: string; marks: string; env: NodeJS.ProcessEnv } {
  const dir = nodeProject(name), home = fresh(`${name}-home`), marks = fresh(`${name}-marks`), bin = fresh(`${name}-bin`);
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config') };
  delete env.GIT_CONFIG_GLOBAL;
  const prog = (what: string, then = 'cat'): string => { put(bin, what, `#!/bin/sh\ntouch '${marks}/${what}'\n${then}\n`, 0o755); return join(bin, what); };
  const hooks = (where: string): string => { for (const h of ['pre-commit', 'post-commit', 'commit-msg', 'post-index-change', 'post-checkout', 'reference-transaction']) put(bin, `${where}/${h}`, `#!/bin/sh\ntouch '${marks}/${where}-${h}'\n`, 0o755); return join(bin, where); };
  const set = (where: string[], tag: string): void => {
    const all = { 'core.fsmonitor': prog(`${tag}-fsmonitor`, 'exit 1'), 'core.hooksPath': hooks(`${tag}-hooks`), 'commit.gpgsign': 'true', 'tag.gpgsign': 'true', 'gpg.program': prog(`${tag}-gpg`, 'exit 1'), 'core.autocrlf': 'true', 'core.safecrlf': 'true', 'diff.external': prog(`${tag}-diff`), 'diff.evil.textconv': prog(`${tag}-textconv`, 'cat "$1"'), 'filter.evil.clean': prog(`${tag}-clean`), 'filter.evil.smudge': prog(`${tag}-smudge`), 'filter.evil.required': 'true', 'core.excludesFile': join(bin, 'ignore'), 'core.attributesFile': join(bin, 'attributes') };
    for (const [k, v] of Object.entries(all)) ok(dir, 'git', [...where, k, v], env);
  };
  put(bin, 'ignore', '*.txt\n');
  put(bin, 'attributes', '*.md filter=evil diff=evil\n');
  put(bin, 'template/config', `[diff]\n\texternal = ${prog('template-diff')}\n`);
  put(bin, 'template/hooks/pre-commit', `#!/bin/sh\ntouch '${marks}/template'\n`, 0o755);
  put(dir, '.gitattributes', '*.js filter=evil diff=evil text eol=crlf\n*.txt text eol=crlf ident working-tree-encoding=UTF-16\n');
  set(['config', '--global'], 'global');
  ok(dir, 'git', ['config', '--global', 'init.templateDir', join(bin, 'template')], env);
  set(['config'], 'local');
  ok(dir, 'git', ['config', 'core.worktree', home], env);
  return { dir, marks, env };
}

describe('git settings', () => {
  it('of the person and of the project run nothing and turn no byte, in start, a run and take', async () => {
    const { dir, marks, env } = hostile('hostile'), ran = (): string[] => fs.readdirSync(marks).sort();
    for (const f of ran()) fs.rmSync(join(marks, f));
    const was = snap(dir), { copy } = await began(dir, INPUT, env);
    expect(ran()).toEqual([]);
    expect(differ(was, snap(dir))).toEqual([]);
    swap(copy, 'packages/price/index.js', 'a + b', 'b + a');
    put(copy, 'made.txt', '$Id$ line\n');
    land(copy, env);
    // A global diff.external no setting of a repository turns off: the CLI leaves the global file out in a copy.
    ok(copy, 'git', ['diff', 'HEAD~1'], { ...env, GIT_CONFIG_GLOBAL: '/dev/null' });
    for (const args of [['status'], ['log', '-p'], ['show'], ['checkout', '-q', 'HEAD~1', '--', '.'], ['checkout', '-q', 'HEAD', '--', '.'], ['tag', 'x']]) ok(copy, 'git', args, env);
    expect(ran()).toEqual([]);
    const r = await take(dir, copy, env);
    expect([r.err, ran()]).toEqual(['', []]);
    expect(get(dir, 'made.txt')).toBe('$Id$ line\n');
    expect(get(dir, 'packages/price/index.js')).not.toMatch(/\r/);
    // The bait is live: the same settings do run in the person's own folder.
    ok(dir, 'git', ['config', '--unset', 'core.worktree'], env);
    run(dir, 'git', ['add', '-A'], env);
    run(dir, 'git', ['commit', '-m', 'x'], env);
    expect(ran()).toEqual(expect.arrayContaining(['local-clean', 'local-fsmonitor', 'local-gpg']));
  });

  it('are out of every command the CLI runs in a copy: the global file is none there, and the person\'s in the project', async () => {
    const dir = nodeProject('global'), { copy } = await began(dir), seen = join(fresh('seen'), 'x');
    const home = fresh('home'), env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: undefined, SEEN: seen };
    put(home, '.gitconfig', '[alias]\n\tours = !true\n');
    put(home, 'flow/workflow.json', JSON.stringify({ name: 'look', briefs: 'xp-run/briefs', sandbox: false, steps: [{ name: 'look', gate: 'git config --get alias.ours > "$SEEN"; false' }] }));
    put(dir, 'xp-run/briefs/x.md', 'x\n');
    for (const cwd of [dir, copy]) ok(cwd, process.execPath, [join(ROOT, 'dist/cli.js'), join(home, 'flow'), 'mark'], env);
    const read = (cwd: string): string => { run(cwd, process.execPath, [join(ROOT, 'dist/cli.js'), join(home, 'flow'), 'step'], env); return get(seen, ''); };
    expect([read(dir), read(copy)]).toEqual(['!true\n', '']);
  });

  it('fetch nothing for a clone that lacks a file: the start says which, the clone as it was', async () => {
    const up = fresh('whole'), dir = join(fresh('partial'), 'shop');
    gitHere(up);
    put(up, 'sub/.gitignore', '*.log\n');
    flow(up);
    commit(up);
    for (const k of ['uploadpack.allowFilter', 'uploadpack.allowAnySHA1InWant']) ok(up, 'git', ['config', k, 'true']);
    ok(up, 'git', ['clone', '-q', '--filter=blob:none', '--sparse', `file://${up}`, dir]);
    ok(dir, 'git', ['sparse-checkout', 'set', '.xp-engine']);
    put(dir, 'sub/mine.log', 'x\n');
    const was = snap(dir), r = await start(dir, INPUT);
    expect([r.code, r.err]).toEqual([2, expect.stringContaining('could not fetch')]);
    expect(differ(was, snap(dir))).toEqual([]);
  });

  it('a GIT_DIR or GIT_INDEX_FILE left in the environment leads nowhere', async () => {
    const dir = nodeProject('git-env'), other = nodeProject('git-env-other'), was = snap(other);
    const { copy } = await began(dir, INPUT, { ...process.env, GIT_DIR: join(other, '.git'), GIT_INDEX_FILE: join(other, '.git/index'), GIT_WORK_TREE: other });
    expect(differ(was, snap(other))).toEqual([]);
    expect(there(copy, '.git/HEAD')).toBe(true);
  });
});
