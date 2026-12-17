import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { git, repo } from './helpers/repo.js';
import { harnessCheck } from '../src/harness-check.js';
import { loadHarnesses, resetHarnesses } from '../src/own-harness.js';
import { sandboxDir, scratchDir } from '../src/scratch.js';
import { containerOf, homeDir, loginChecks } from '../src/sandbox.js';
import { ROOT } from '../src/cli.js';
import { gateOf } from '../src/workflow.js';
import { fakeRuntime } from './helpers/runtime.js';
import { tempDir } from './helpers/temp-dir.js';
import { spawn, spawnSync } from 'node:child_process';
import type { Runner } from '../src/harness.js';

// A project with .xp-engine/harnesses/mine.mjs committed: its command names the prompt file.
function project(): string {
  const cwd = repo();
  mkdirSync(join(cwd, '.xp-engine', 'harnesses'), { recursive: true });
  writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), "export default { models: {}, preamble: () => '', command: d => ['mine', d.promptFile], sandbox: { hosts: [], env: [], login: [], home: () => {}, clean: () => {} } };\n");
  git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'mine');
  return cwd;
}

// hello's two agents, as hello.test.ts plays them: the answer first, then the summary; the repos it ran in.
const seen: string[] = [];
const working: Runner = (_argv, cwd) => {
  seen.push(cwd);
  const answer = join(cwd, '01-check.answer.md');
  if (!existsSync(answer)) writeFileSync(answer, '# Check\n\nHello there, harness.\nNice to meet you.\n');
  else writeFileSync(join(cwd, '01-check.summary.md'), 'A greeting.\n');
  return { code: 0, stderr: '' };
};

type Spy = { mock: { calls: unknown[][] } };
let out: Spy, err: Spy;
const printed = (s: Spy): string => s.mock.calls.map(c => String(c[0])).join('');
beforeEach(() => {
  process.env.CI = 'true';
  seen.length = 0;
  resetHarnesses();
  out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});
afterEach(() => { vi.restoreAllMocks(); resetHarnesses(); delete process.env.CI; });

describe('xp-engine check-harness <name>', () => {
  it('reaches done on a working harness', async () => {
    expect(await harnessCheck(project(), 'mine', working)).toBe(0);
    expect(printed(out)).toMatch(/draft[\s\S]*extras/);
  });

  it('stops with the harness\'s words when it fails', async () => {
    expect(await harnessCheck(project(), 'mine', () => ({ code: 3, stderr: 'no model' }))).toBe(2);
    expect(printed(err)).toContain('no model');
  });

  it('fails when a step lands only by its fallback', async () => {
    expect(await harnessCheck(project(), 'mine', () => ({ code: 0, stderr: '' }))).toBe(1);
    expect(printed(err)).toContain('draft landed by its fallback, extras/summary landed by its fallback: mine never did the work\n');
  });

  it('names only the steps that landed by their fallback', async () => {
    const answerOnly: Runner = (_argv, cwd) => { writeFileSync(join(cwd, '01-check.answer.md'), '# Check\n\nHello there, harness.\nNice to meet you.\n'); return { code: 0, stderr: '' }; };
    expect(await harnessCheck(project(), 'mine', answerOnly)).toBe(1);
    expect(printed(err)).toBe('extras/summary landed by its fallback: mine never did the work\n');
  });

  it('stops before anything on an unknown harness', async () => {
    expect(await harnessCheck(project(), 'nope', working)).toBe(2);
    expect(printed(err)).toContain('unknown harness "nope"');
    expect(seen).toEqual([]);
  });

  it('says it costs real calls before it starts', async () => {
    await harnessCheck(project(), 'mine', working);
    expect(String(out.mock.calls[0][0])).toBe('This runs a few real agent tasks on mine, on your login or your model.\n');
  });

  it('leaves nothing behind', async () => {
    await harnessCheck(project(), 'mine', working);
    const ran = seen[0];
    expect(basename(ran)).toMatch(/^xp-engine-check-harness-/);
    expect(existsSync(ran)).toBe(false);
    const cache = dirname(scratchDir(project()));
    expect(readdirSync(cache).filter(n => n.startsWith(`${basename(ran)}-`))).toEqual([]);
  });

  it('runs on the project\'s committed harness', async () => {
    const cwd = project();
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), 'throw new Error("working copy");\n');
    expect(await harnessCheck(cwd, 'mine', working)).toBe(0);
    expect(readFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), 'utf-8')).toContain('working copy');
  });

  it('runs on the project\'s committed harness when its .gitattributes export-ignores dot paths', async () => {
    fakeRuntime();
    const cwd = project();
    writeFileSync(join(cwd, '.gitattributes'), '/.* export-ignore\n');
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'export attributes');
    expect(await harnessCheck(cwd, 'mine', working)).toBe(0);
  });

  it('lends the project\'s kept login to the check, and takes it back', async () => {
    const cwd = repo();
    mkdirSync(join(cwd, '.xp-engine', 'harnesses'), { recursive: true });
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), "export default { models: {}, preamble: () => '', command: d => ['mine', d.promptFile], sandbox: { hosts: [], env: [], login: ['.mine/auth.json'], home: () => {}, clean: () => {} } };\n");
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'mine');
    mkdirSync(join(sandboxDir(cwd), 'logins', '.mine'), { recursive: true });
    writeFileSync(join(sandboxDir(cwd), 'logins', '.mine', 'auth.json'), 'kept');
    const lent: boolean[] = [];
    const run: Runner = (argv, at) => { lent.push(existsSync(join(sandboxDir(at), 'logins', '.mine', 'auth.json'))); return working(argv, at); };
    expect(await harnessCheck(cwd, 'mine', run)).toBe(0);
    expect(lent).toEqual([true, true]);
    expect(readFileSync(join(sandboxDir(cwd), 'logins', '.mine', 'auth.json'), 'utf-8')).toBe('kept');
  });

  it('never lends a host file through a link the box planted on the login\'s way', async () => {
    const cwd = repo();
    mkdirSync(join(cwd, '.xp-engine', 'harnesses'), { recursive: true });
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), "export default { models: {}, preamble: () => '', command: d => ['mine', d.promptFile], sandbox: { hosts: [], env: [], login: ['.mine/auth.json'], home: () => {}, clean: () => {} } };\n");
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'mine');
    const host = mkdtempSync(join(tmpdir(), 'xp-host-'));
    writeFileSync(join(host, 'auth.json'), 'the human\'s');
    mkdirSync(homeDir(cwd), { recursive: true });
    symlinkSync(host, join(homeDir(cwd), '.mine'));
    const lent: boolean[] = [];
    const run: Runner = (argv, at) => { lent.push(existsSync(join(homeDir(at), '.mine', 'auth.json'))); return working(argv, at); };
    expect(await harnessCheck(cwd, 'mine', run)).toBe(0);
    expect(lent).toEqual([false, false]);
    expect(readFileSync(join(host, 'auth.json'), 'utf-8')).toBe('the human\'s');
  });

  // A killed check runs no cleanup: the lent login sat in its throwaway's scratch, the project logged out.
  it('takes a login lent to a check that was killed back at the project\'s next login read', async () => {
    const cwd = repo();
    mkdirSync(join(cwd, '.xp-engine', 'harnesses'), { recursive: true });
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), "export default { models: {}, preamble: () => '', command: d => ['mine', d.promptFile], sandbox: { hosts: [], env: [], login: ['.mine/auth.json'], home: () => {}, clean: () => {} } };\n");
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'mine');
    const kept = join(sandboxDir(cwd), 'logins', '.mine', 'auth.json');
    mkdirSync(dirname(kept), { recursive: true });
    writeFileSync(kept, 'kept');
    // The harness's program: it signals that it runs, then works for long.
    const bin = tempDir('xp-mine-bin-');
    const started = join(bin, 'started');
    writeFileSync(join(bin, 'mine'), `#!/bin/sh\ntouch '${started}'\nsleep 30\n`);
    chmodSync(join(bin, 'mine'), 0o755);
    spawnSync(process.execPath, [join(ROOT, 'dist', 'cli.js'), 'hello', 'mark'], { cwd });
    const check = spawn(process.execPath, [join(ROOT, 'dist', 'cli.js'), 'check-harness', 'mine'], { cwd, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdio: 'ignore' });
    onTestFinished(() => { check.kill('SIGKILL'); });
    for (const end = Date.now() + 20_000; !existsSync(started) && Date.now() < end;) await new Promise(r => setTimeout(r, 100));
    expect(existsSync(kept)).toBe(false);
    check.kill('SIGKILL');
    await new Promise(r => check.once('exit', r));
    await loadHarnesses(cwd);
    expect(loginChecks({ name: 'x', brief: () => null, sandbox: () => ({ image: 'i' }), steps: [{ name: 'a', agent: 'x:a', harness: 'mine', gate: () => gateOf([]) }] }, cwd)).toEqual([{ id: 'login', status: 'PASS', message: 'mine: logged in inside the sandbox (kept at the last stop)' }]);
    expect(readFileSync(kept, 'utf-8')).toBe('kept');
  }, 40_000);

  // A second check overwrote the first's lend record; the first then removed its throwaway with the login in it.
  it('refuses while another live check holds the lent login: one holder at a time', async () => {
    const cwd = repo();
    mkdirSync(join(cwd, '.xp-engine', 'harnesses'), { recursive: true });
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), "export default { models: {}, preamble: () => '', command: d => ['mine', d.promptFile], sandbox: { hosts: [], env: [], login: ['.mine/auth.json'], home: () => {}, clean: () => {} } };\n");
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'mine');
    const other = spawn('sleep', ['30'], { stdio: 'ignore' });
    onTestFinished(() => { other.kill(); });
    const lent = JSON.stringify({ pid: other.pid, to: tempDir('xp-other-check-'), files: ['.mine/auth.json'] });
    writeFileSync(join(sandboxDir(cwd), 'lent.json'), lent);
    expect(await harnessCheck(cwd, 'mine', working)).toBe(2);
    expect(printed(err)).toContain('one holder at a time');
    expect(readFileSync(join(sandboxDir(cwd), 'lent.json'), 'utf-8')).toBe(lent);
  });

  // A dead lender's give-back that cannot move the file left the record: every later check refused as if one ran.
  it('names the lent file and the record when a dead check\'s login will not move back, never another live check', async () => {
    const cwd = repo();
    mkdirSync(join(cwd, '.xp-engine', 'harnesses'), { recursive: true });
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), "export default { models: {}, preamble: () => '', command: d => ['mine', d.promptFile], sandbox: { hosts: [], env: [], login: ['.mine/auth.json'], home: () => {}, clean: () => {} } };\n");
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'mine');
    const to = tempDir('xp-dead-check-');
    mkdirSync(join(to, '.mine'));
    writeFileSync(join(to, '.mine', 'auth.json'), 'lent');
    writeFileSync(join(sandboxDir(cwd), 'logins'), 'in the way');
    const dead = spawnSync('true').pid;
    writeFileSync(join(sandboxDir(cwd), 'lent.json'), JSON.stringify({ pid: dead, to, files: ['.mine/auth.json'] }));
    expect(await harnessCheck(cwd, 'mine', working)).toBe(2);
    expect(printed(err)).not.toContain('another check-harness');
    expect(printed(err)).toContain(join(to, '.mine', 'auth.json'));
    expect(printed(err)).toContain(join(sandboxDir(cwd), 'lent.json'));
  });

  it('exits 2 naming the cause in a folder with no commit, never a stack trace', async () => {
    const cwd = tempDir('xp-no-commit-');
    git(cwd, 'init', '-q');
    expect(await harnessCheck(cwd, 'claude', working)).toBe(2);
    expect(printed(err)).toMatch(/check-harness: .+\n$/);
  });

  it('keeps the login where it is when it cannot be lent back, naming where', async () => {
    const cwd = repo();
    mkdirSync(join(cwd, '.xp-engine', 'harnesses'), { recursive: true });
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), "export default { models: {}, preamble: () => '', command: d => ['mine', d.promptFile], sandbox: { hosts: [], env: [], login: ['.mine/auth.json'], home: () => {}, clean: () => {} } };\n");
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'mine');
    const logins = join(sandboxDir(cwd), 'logins');
    mkdirSync(join(logins, '.mine'), { recursive: true });
    writeFileSync(join(logins, '.mine', 'auth.json'), 'kept');
    let held = '';
    const run: Runner = (argv, at) => { held = join(sandboxDir(at), 'logins', '.mine', 'auth.json'); rmSync(logins, { recursive: true }); writeFileSync(logins, 'in the way'); return working(argv, at); };
    expect(await harnessCheck(cwd, 'mine', run)).toBe(0);
    expect(readFileSync(held, 'utf-8')).toBe('kept');
    expect(printed(err)).toContain(held);
  });

  it('refuses while the project\'s sandbox runs: its login is the box\'s, one holder at a time', async () => {
    const cwd = project();
    fakeRuntime();
    spawnSync('podman', ['run', '-d', '--name', containerOf(cwd), 'img']);
    expect(await harnessCheck(cwd, 'mine', working)).toBe(2);
    expect(printed(err)).toContain('the sandbox is running');
  });

  it('never lends the login back through a link the box planted on the way', async () => {
    const cwd = repo();
    mkdirSync(join(cwd, '.xp-engine', 'harnesses'), { recursive: true });
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), "export default { models: {}, preamble: () => '', command: d => ['mine', d.promptFile], sandbox: { hosts: [], env: [], login: ['.mine/auth.json'], home: () => {}, clean: () => {} } };\n");
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'mine');
    const host = mkdtempSync(join(tmpdir(), 'xp-host-'));
    writeFileSync(join(host, 'auth.json'), 'the human\'s');
    mkdirSync(homeDir(cwd), { recursive: true });
    symlinkSync(host, join(homeDir(cwd), '.mine'));
    const run: Runner = (argv, at) => { mkdirSync(join(homeDir(at), '.mine'), { recursive: true }); writeFileSync(join(homeDir(at), '.mine', 'auth.json'), 'the agent\'s'); return working(argv, at); };
    expect(await harnessCheck(cwd, 'mine', run)).toBe(0);
    expect(readFileSync(join(host, 'auth.json'), 'utf-8')).toBe('the human\'s');
  });
});
