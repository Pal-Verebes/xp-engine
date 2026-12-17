import { describe, it, expect, vi, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { folder, project, subjects, HI, HI_FILES } from './helpers/folder.js';
import { dispatchTranscript } from './helpers/transcript.js';
import { git } from './helpers/repo.js';
import { tempDir } from './helpers/temp-dir.js';
import { AGENT, cli, folderPath, folderStopGate, ROOT } from '../src/cli.js';
import { folderWorkflow } from '../src/folder.js';
import { stopGate } from '../src/main.js';
import type { Runner } from '../src/harness.js';
import { promptDir } from '../src/scratch.js';
import { posixPath, shell } from '../src/os.js';

// The CLI run from a project directory, its stdout captured.
async function inProject(cwd: string, argv: string[], runner?: Runner): Promise<{ code: number; out: string }> {
  const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const saved = process.cwd();
  process.chdir(cwd);
  try {
    // A folder by its path, accepted as it stands first.
    if (argv.length > 1 && argv[0] !== 'hello') { await cli([argv[0], 'mark']); out.mockClear(); }
    const code = await cli(argv, runner);
    return { code, out: out.mock.calls.map(c => String(c[0])).join('') };
  } finally {
    process.chdir(saved);
    out.mockRestore();
  }
}

// A fake harness that writes the answer, recording which harness ran.
const answering = (ran: string[]): Runner => (argv, cwd) => { ran.push(argv[0]); writeFileSync(join(cwd, '01-hi.answer.md'), 'hi\n'); return { code: 0, stderr: '' }; };

describe('xp-engine', () => {
  afterEach(() => vi.restoreAllMocks());

  it('takes a folder by path, else by the name of one the engine ships', () => {
    const dir = folder(HI, HI_FILES);
    expect(folderPath(dir, '/')).toBe(dir);
    expect(folderPath('hello', tempDir('xp-engine-elsewhere-'))).toBe(join(ROOT, 'folders', 'hello'));
    expect(ROOT).toBe(resolve(import.meta.dirname, '..'));
  });

  it('finds a project\'s own workflow by its name, before a shipped one; a folder of that name without a workflow.json hides none', async () => {
    const cwd = project(), at = (name: string): string => join(cwd, '.xp-engine/workflows', name);
    for (const name of ['mails', 'hello']) cpSync(folder({ ...HI, sandbox: false }, HI_FILES), at(name), { recursive: true });
    mkdirSync(join(cwd, 'mails'));
    expect(folderPath('mails', cwd)).toBe(at('mails'));
    expect(folderPath('hello', cwd)).toBe(at('hello'));
    expect(folderPath('.xp-engine/workflows/mails', cwd)).toBe(at('mails'));
    expect((await inProject(cwd, ['mails', 'check'])).out).toContain('PASS trust draft');
    cpSync(at('mails'), join(cwd, 'mails'), { recursive: true });
    expect(folderPath('mails', cwd)).toBe(join(cwd, 'mails'));
  });

  it('run drives the folder on the named harness and prints done', async () => {
    const ran: string[] = [];
    expect(await inProject(project(), [folder(HI, HI_FILES), 'run', '--harness', 'codex'], answering(ran))).toEqual({ code: 0, out: '{"done":true}\n' });
    expect(ran).toEqual(['codex']);
  });

  it('run gives a Claude Code dispatch this plugin and its stop gate', async () => {
    const argv: string[][] = [];
    const run: Runner = (a, cwd) => { argv.push(a); writeFileSync(join(cwd, '01-hi.answer.md'), 'hi\n'); return { code: 0, stderr: '' }; };
    await inProject(project(), [folder(HI, HI_FILES), 'run'], run);
    expect(argv[0].slice(argv[0].indexOf('--plugin-dir'), argv[0].indexOf('--plugin-dir') + 2)).toEqual(['--plugin-dir', ROOT]);
    expect(argv[0][argv[0].indexOf('--settings') + 1]).toContain(`${posixPath(join(ROOT, 'bin', 'xp-engine'))}\\" stop-gate`);
  });

  it('run exits 1 on a halt and 2 when a harness process fails, with its error', async () => {
    const red = folder({ ...HI, doctor: 'echo "no node"; exit 1' }, HI_FILES);
    expect(await inProject(project(), [red, 'run'], answering([]))).toEqual({ code: 1, out: '{"halt":"doctor FAIL: doctor: no node"}\n' });
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect((await inProject(project(), [folder(HI, HI_FILES), 'run'], () => ({ code: 1, stderr: 'not logged in' }))).code).toBe(2);
    expect(err.mock.calls.map(c => String(c[0])).join('')).toBe('draft: claude exited 1: not logged in\n');
  });

  it('check prints one row per check and exits 1 on a FAIL', async () => {
    const lax = folder({ ...HI, steps: [HI.steps[0], { name: 'draft', prompt: 'prompts/draft.md', gate: 'true' }] }, HI_FILES);
    const r = await inProject(project(), [lax, 'check']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('PASS names\n');
    expect(r.out).toContain('FAIL trust draft: the gate passes before the agent works: it verifies nothing\n');
  });

  it('stop-gate finds the folder of the checkout its dispatch belongs to, with two projects at once', async () => {
    const one = folder(HI, HI_FILES);
    const two = folder({ ...HI, steps: [HI.steps[0], { ...HI.steps[1], gate: 'echo "two says no"; exit 1' }] }, HI_FILES);
    const [p1, p2] = [project(), project()];
    const f1 = JSON.parse((await inProject(p1, [one, 'step'])).out) as { promptFile: string };
    const f2 = JSON.parse((await inProject(p2, [two, 'step'])).out) as { promptFile: string };
    const stop = (promptFile: string) => folderStopGate(JSON.stringify({ agent_transcript_path: dispatchTranscript(promptFile) }));
    expect(await stop(f2.promptFile)).toEqual({ code: 2, stderr: 'draft: two says no' });
    expect(await stop(f1.promptFile)).toEqual({ code: 2, stderr: 'draft: answer: 01-hi.answer.md missing' });
    expect(readFileSync(join(promptDir(p1), 'folder'), 'utf-8')).toBe(one);
  });

  it("stop-gate never judges a dispatch by another folder's gate: its report, or its own hook", async () => {
    const a = folder({ ...HI, sandbox: false }, HI_FILES);
    const b = folder({ ...HI, name: 'other', sandbox: false, steps: [HI.steps[0], { ...HI.steps[1], gate: 'true' }, HI.steps[2]] }, HI_FILES);
    const p = project();
    const handed = JSON.parse((await inProject(p, [a, 'step'])).out) as { promptFile: string };
    const input = JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.promptFile) });
    await inProject(p, [b, 'report']);
    expect(await folderStopGate(input)).toEqual({ code: 2, stderr: 'draft: answer: 01-hi.answer.md missing' });
    const saved = process.cwd();
    process.chdir(p);
    try { expect(await stopGate(folderWorkflow(b, { agent: AGENT }), input)).toEqual({ code: 0, stderr: '' }); } finally { process.chdir(saved); }
    expect(JSON.parse((await inProject(p, [a, 'step', '--verify'])).out)).toMatchObject({ step: 'draft' });
    expect(subjects(p)).not.toMatch(/: draft/);
  });

  it("a step of another folder that hands nothing out leaves the Stop hook on the folder that dispatched", async () => {
    const a = folder(HI, HI_FILES);
    const p = project();
    const handed = JSON.parse((await inProject(p, [a, 'step'])).out) as { promptFile: string };
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await inProject(p, [folder({ ...HI, name: 'other', briefs: 'none' }, HI_FILES), 'step']);
    err.mockRestore();
    expect(await folderStopGate(JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.promptFile) }))).toEqual({ code: 2, stderr: 'draft: answer: 01-hi.answer.md missing' });
  });

  it('stop-gate passes when the folder its checkout last ran is gone', async () => {
    const gone = folder(HI, HI_FILES);
    const p = project();
    const handed = JSON.parse((await inProject(p, [gone, 'step'])).out) as { promptFile: string };
    rmSync(gone, { recursive: true });
    expect(await folderStopGate(JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.promptFile) }))).toEqual({ code: 0, stderr: '' });
  });

  it('stop-gate passes an agent that is no dispatch', async () => {
    const transcript = join(tempDir('xp-engine-t-'), 't.jsonl');
    writeFileSync(transcript, '{"type":"user","message":{"content":"hello"}}\n');
    expect(await folderStopGate(JSON.stringify({ agent_transcript_path: transcript }))).toEqual({ code: 0, stderr: '' });
  });

  it('refuses a drive, exit 2, in a project that is no repository with a commit or has no identity to commit as', async () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const said = (): string => err.mock.calls.map(c => String(c[0])).join('');
    const bare = tempDir('xp-engine-bare-');
    expect(await inProject(bare, ['hello', 'step'])).toEqual({ code: 2, out: '' });
    expect(said()).toBe(`${bare} is not a git repository with a commit: git init && git commit --allow-empty -m Start\n`);
    err.mockClear();
    const saved = { ...process.env };
    const cwd = project();
    let text = '';
    try {
      for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) delete process.env[k];
      Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
      expect(await inProject(cwd, ['hello', 'step'])).toEqual({ code: 2, out: '' });
      text = said();
      // A CI that sets only the author: the engine commits as committer too.
      err.mockClear();
      Object.assign(process.env, { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@a' });
      expect(await inProject(cwd, ['hello', 'step'])).toEqual({ code: 2, out: '' });
      text += said();
    } finally { process.env = saved; err.mockRestore(); }
    expect(text).toMatch(/^git has no identity to commit as: set git config user\.name and user\.email: .*\ngit has no identity to commit as: .*\n$/);
  });

  it("refuses a drive, exit 2, from a subdirectory of the repository, naming its top: the engine works on one root", async () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const cwd = project();
    const sub = join(cwd, 'pkg');
    mkdirSync(sub);
    try {
      expect(await inProject(sub, ['hello', 'step'])).toEqual({ code: 2, out: '' });
      expect(err.mock.calls.map(c => String(c[0])).join('')).toBe(`${sub} is not the repository's top: run it from ${cwd}\n`);
    } finally { err.mockRestore(); }
    expect(existsSync(join(sub, '.xp'))).toBe(false);
  });

  it('prints its usage and exits 2 without a folder and verb, or on a folder with no workflow.json', async () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect((await inProject(project(), [])).code).toBe(2);
    expect((await inProject(project(), [tempDir('xp-engine-empty-'), 'step'])).code).toBe(2);
    expect(String(err.mock.calls[0][0])).toMatch(/^Usage: xp-engine <folder> /);
  });

  it('the bin runs the built CLI', () => {
    const r = spawnSync(shell(), [join(ROOT, 'bin', 'xp-engine')], { encoding: 'utf-8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/^Usage: xp-engine <folder> /);
  });

  it('runs when its path holds a link, as a plugin cache or a junction gives it', () => {
    const link = join(tempDir('xp-engine-link-'), 'engine');
    symlinkSync(ROOT, link);
    const r = spawnSync(process.execPath, [join(link, 'dist', 'cli.js'), 'no-such-folder', 'check'], { encoding: 'utf-8' });
    expect([r.status, r.stderr]).toEqual([2, expect.stringContaining('no workflow.json in')]);
  });

  it('the bin has a cmd twin on the same CLI, for cmd and PowerShell; on Windows it runs', () => {
    expect(readFileSync(join(ROOT, 'bin', 'xp-engine'), 'utf-8')).toContain('/../dist/cli.js"');
    expect(readFileSync(join(ROOT, 'bin', 'xp-engine.cmd'), 'utf-8')).toContain('node "%~dp0..\\dist\\cli.js" %*\r\n');
    if (process.platform !== 'win32') return;
    const r = spawnSync(join(ROOT, 'bin', 'xp-engine.cmd'), [], { encoding: 'utf-8', shell: true });
    expect([r.status, r.stderr]).toEqual([2, expect.stringMatching(/^Usage: xp-engine <folder> /)]);
  });

  it('check leaves the Stop hook on the folder this checkout runs, so a gate may check another folder', async () => {
    const one = folder(HI, HI_FILES);
    const cwd = project();
    await inProject(cwd, [one, 'step']);
    await inProject(cwd, [folder(HI, HI_FILES), 'check']);
    expect(readFileSync(join(promptDir(cwd), 'folder'), 'utf-8')).toBe(one);
  });

  it('refuses a drive, exit 2, while its folder in the project has changes not committed: the gate would put them back', async () => {
    const cwd = project();
    cpSync(folder(HI, HI_FILES), join(cwd, 'flow'), { recursive: true });
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'flow');
    writeFileSync(join(cwd, 'flow', 'prompts', 'draft.md'), 'Write it better.\n');
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(await inProject(cwd, ['flow', 'step'])).toEqual({ code: 2, out: '' });
    expect(String(err.mock.calls[0][0])).toMatch(/^changes not committed where no step changes: flow\/prompts\/draft\.md; commit them first/);
  });

  it('step with the sandbox on and not running halts with the line that opens a session', async () => {
    delete process.env.CI;
    const cwd = project();
    try {
      const r = await inProject(cwd, ['hello', 'step']);
      expect(r.code).toBe(1);
      expect(JSON.parse(r.out)).toEqual({ halt: `the sandbox is not running: open a session in it in a terminal: cd '${cwd}' && '${join(ROOT, 'bin', 'xp-engine')}' 'hello' session` });
    } finally { process.env.CI = 'true'; }
  });

  it('quotes the session line\'s words: a folder with a space stays one argument', async () => {
    delete process.env.CI;
    const at = join(tempDir('xp-engine-flows-'), 'my $flows');
    const cwd = project();
    try {
      renameSync(folder(HI, HI_FILES), at);
      const line = (JSON.parse((await inProject(cwd, [at, 'step'])).out) as { halt: string }).halt.split(' && ')[1];
      const words = spawnSync('sh', ['-c', `printf '%s\\n' ${line}`], { encoding: 'utf-8' }).stdout.trim().split('\n');
      expect(words).toEqual([join(ROOT, 'bin', 'xp-engine'), at, 'session']);
    } finally { process.env.CI = 'true'; }
  });

  it('lists session and shell in its usage', async () => {
    const e = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await inProject(project(), []);
    expect(String(e.mock.calls[0][0])).toContain('| session [<first prompt>] | shell |');
  });
});
