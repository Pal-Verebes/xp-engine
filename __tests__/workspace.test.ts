import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Readable } from 'node:stream';
import { spawn } from 'node:child_process';
import { main, stopGate } from '../src/main.js';
import { dispatchTranscript } from './helpers/transcript.js';
import { ROOT } from '../src/cli.js';
import { readUsageRows } from '../src/usage.js';
import { recordUsage } from '../src/gate.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, statSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { edited, repo, git, toyBrief } from './helpers/repo.js';
import { parted } from './helpers/parted.js';
import { boxHome, fakeRuntime } from './helpers/runtime.js';
import { tempDir } from './helpers/temp-dir.js';
import { racyRewrite } from './helpers/racy.js';
import { until } from './helpers/ready.js';
import { pendingHandout, recordHandout, workTree } from '../src/artifacts.js';
import { appendRow, rows } from '../src/history.js';
import { scratchDir } from '../src/scratch.js';
import { homeDir, projectRun, relayDir, run, startSandbox, stopSandbox } from '../src/sandbox.js';
import { relay, serve } from '../src/relay.js';
import { partPidFile, runPart } from '../src/parts.js';
import { STILL_RUNNING } from '../src/claude-code.js';
import { runStep } from '../src/step.js';
import { bringBack, dropUntaken, exportTree, handOut, headRepo, layTree, leftTree, removeTree, workspaceDir } from '../src/workspace.js';
import { gateOf, type Workflow } from '../src/workflow.js';
import { putBack } from '../src/gate.js';

const hasOut = (cwd: string) => gateOf([{ id: 'out', status: existsSync(join(cwd, 'out.txt')) ? 'PASS' : 'FAIL', message: 'out.txt missing' }]);

// The toy workflow in a sandbox: `work` needs out.txt in the checkout; `next` passes.
const boxed = (context: (cwd: string) => string = () => 'Write out.txt.', next: (cwd: string) => string = () => 'Next.'): Workflow => ({
  name: 'xp', brief: toyBrief('next'), sandbox: () => ({ image: 'x' }),
  steps: [
    { name: 'ready', gate: () => gateOf([]) },
    { name: 'work', agent: 'toy', context, gate: hasOut },
    { name: 'next', agent: 'toy', context: next, gate: () => gateOf([]) },
  ],
});

function withFiles(): string {
  return withFilesAt(repo());
}

function withFilesAt(cwd: string): string {
  writeFileSync(join(cwd, 'keep.txt'), 'one\n');
  writeFileSync(join(cwd, 'old.txt'), 'old\n');
  writeFileSync(join(cwd, '.gitignore'), 'deps/\n');
  mkdirSync(join(cwd, 'deps'));
  writeFileSync(join(cwd, 'deps', 'lib.js'), '');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', 'files');
  startSandbox(boxed(), cwd, ROOT);
  return cwd;
}

let runtime: ReturnType<typeof fakeRuntime>;
beforeEach(() => { runtime = fakeRuntime(); process.env.HOME = tempDir('xp-home-'); });

describe('a sandboxed step works in a plain directory, brought back before its gate', () => {
  it('hands out the tree as git would commit it, without the audit log, over a commit of that tree: a box command reads git as on the host', async () => {
    const cwd = withFiles();
    writeFileSync(join(cwd, 'new.txt'), 'untracked\n');
    expect(await runStep(boxed(), cwd)).toMatchObject({ step: 'work' });
    const ws = workspaceDir(cwd);
    expect(readdirSync(ws).sort()).toEqual(['.git', '.gitignore', 'brief', 'keep.txt', 'new.txt', 'old.txt']);
    expect(existsSync(join(ws, '.xp', '.gate-history'))).toBe(false);
    // In the box: the project's own commands (say `git diff HEAD...HEAD`) see a commit of the handed tree, the work as changes over it.
    const inBox = (...args: string[]) => run(cwd, ['git', ...args]);
    expect(inBox('cat-file', '-e', 'HEAD:new.txt').code).toBe(0);
    expect(inBox('diff', '--quiet', 'HEAD...HEAD').code).toBe(0);
    writeFileSync(join(ws, 'keep.txt'), 'changed\n');
    expect(inBox('diff', '--name-only', 'HEAD').stdout?.trim()).toBe('keep.txt');
    expect(inBox('status', '--porcelain').stdout).toBe(' M keep.txt\n');
    // The engine's own files are no change of the work.
    mkdirSync(join(ws, '.xp'), { recursive: true });
    writeFileSync(join(ws, '.xp', 'usage.tsv'), 'x\n');
    expect(inBox('status', '--porcelain').stdout).toBe(' M keep.txt\n');
  });

  it('lays the box\'s git for a checkout whose path holds a percent-escape and a space', async () => {
    const dir = join(tempDir('xp-pct-'), 'a%41 b');
    mkdirSync(dir);
    const cwd = withFilesAt(repo(dir));
    expect(await runStep(boxed(), cwd)).toMatchObject({ step: 'work' });
    expect(run(cwd, ['git', 'cat-file', '-e', 'HEAD:keep.txt']).code).toBe(0);
  });

  it('lays the box\'s git for a checkout whose repository stores SHA-256 objects', async () => {
    const dir = tempDir('xp-sha256-');
    execFileSync('git', ['init', '-q', '--object-format=sha256', dir]);
    const cwd = withFilesAt(repo(dir));
    expect(await runStep(boxed(), cwd)).toMatchObject({ step: 'work' });
    expect(run(cwd, ['git', 'cat-file', '-e', 'HEAD:keep.txt']).code).toBe(0);
  });

  it('hands out again after the checkout\'s repository is made anew in the other object format: no index outlives its repository', async () => {
    const dir = tempDir('xp-sha256-');
    execFileSync('git', ['init', '-q', '--object-format=sha256', dir]);
    const cwd = withFilesAt(repo(dir));
    expect(await runStep(boxed(), cwd)).toMatchObject({ step: 'work' });
    rmSync(join(cwd, '.git'), { recursive: true, force: true });
    execFileSync('git', ['init', '-q', '--object-format=sha1'], { cwd });
    execFileSync('git', ['add', '-A', '--', '.', ':!.xp'], { cwd });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'rebuilt'], { cwd });
    expect(await runStep(boxed(), cwd)).toMatchObject({ step: 'work' });
    expect(run(cwd, ['git', 'cat-file', '-e', 'HEAD:keep.txt']).code).toBe(0);
  });

  it('shows no agent a commit its hand-out left out: the box\'s git holds the handed tree alone', async () => {
    const cwd = withFiles();
    // A context that hides a committed file from the agent.
    const hide = (dir: string): string => { rmSync(join(dir, 'old.txt')); return 'Write out.txt.'; };
    expect(await runStep(boxed(hide), cwd)).toMatchObject({ step: 'work' });
    expect(existsSync(join(workspaceDir(cwd), 'old.txt'))).toBe(false);
    const boxGit = (...args: string[]) => spawnSync('git', ['--git-dir', join(scratchDir(cwd), 'workspace.git'), ...args], { encoding: 'utf-8' });
    expect(boxGit('cat-file', '-e', 'HEAD:old.txt').status).not.toBe(0);
    expect(boxGit('rev-list', '--all').stdout.trim().split('\n')).toHaveLength(1);
    // Nor an earlier lay's leftovers: the start laid the tree holding old.txt; no object or reflog of it stays.
    expect(boxGit('cat-file', '-e', git(cwd, 'rev-parse', 'HEAD:old.txt')).status).not.toBe(0);
    expect(boxGit('rev-parse', '-q', '--verify', 'HEAD@{1}').status).not.toBe(0);
    // The box's commands still read git as on the host: no change at the hand-out, the work as changes over it.
    const inBox = (...args: string[]) => run(cwd, ['git', ...args]);
    expect(inBox('diff', '--quiet', 'HEAD...HEAD').code).toBe(0);
    expect(inBox('status', '--porcelain').stdout).toBe('');
    writeFileSync(join(workspaceDir(cwd), 'keep.txt'), 'changed\n');
    expect(inBox('diff', '--name-only', 'HEAD').stdout?.trim()).toBe('keep.txt');
  });

  it('lets no agent move the box\'s git: a commit there fails, and the next hand-out shows the engine\'s commit', async () => {
    const cwd = withFiles();
    expect(await runStep(boxed(), cwd)).toMatchObject({ step: 'work' });
    const head = run(cwd, ['git', 'rev-parse', 'HEAD']).stdout?.trim();
    const ws = workspaceDir(cwd);
    // Read-only in the box: the agent's add, commit and exclude edit fail, HEAD and the head repository stay the engine's.
    expect(runtime.calls().find(c => c[0] === 'run' && c.includes('--init'))).toContain(`${join(scratchDir(cwd), 'workspace.git')}:${cwd}/.git:ro`);
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    expect(run(cwd, ['git', 'add', '-A']).code).not.toBe(0);
    expect(run(cwd, ['git', '-c', 'user.name=a', '-c', 'user.email=a@a', 'commit', '-q', '--allow-empty', '-m', 'agent']).code).not.toBe(0);
    expect(run(cwd, ['sh', '-c', 'echo out.txt >> .git/info/exclude']).code).not.toBe(0);
    expect(run(cwd, ['git', 'rev-parse', 'HEAD']).stdout?.trim()).toBe(head);
    expect(execFileSync('git', ['--git-dir', join(scratchDir(cwd), 'workspace.git'), 'rev-parse', 'HEAD'], { encoding: 'utf-8' }).trim()).toBe(head);
    expect(readFileSync(join(scratchDir(cwd), 'workspace.git', 'info', 'exclude'), 'utf-8')).not.toMatch(/out\.txt/);
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'next' });
    expect(run(cwd, ['git', 'cat-file', '-e', 'HEAD:out.txt']).code).toBe(0);
    expect(git(cwd, 'log', '-1', '--format=%s')).not.toBe('agent');
  });

  it('lands an addition, a change and a deletion made in the workspace, the audit rows kept', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    writeFileSync(join(ws, 'keep.txt'), 'two\n');
    rmSync(join(ws, 'old.txt'));
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'next' });
    expect(git(cwd, 'log', '-1', '--format=%s')).toBe('xp [01-x]: work');
    expect(git(cwd, 'show', '--name-status', '--format=', 'HEAD').split('\n')).toEqual(expect.arrayContaining(['A\tout.txt', 'M\tkeep.txt', 'D\told.txt']));
    expect(readFileSync(join(cwd, 'keep.txt'), 'utf-8')).toBe('two\n');
    expect(existsSync(join(cwd, 'old.txt'))).toBe(false);
    expect(rows(cwd).map(r => r.split(' ').slice(1).join(' '))).toEqual(['ready PASS', 'work PASS']);
    expect(git(cwd, 'status', '--porcelain')).toBe('');
  });

  describe('a new binary and a new UTF-16 file made in the workspace', () => {
    const binary = Buffer.from([0, 1, 2, 0xff, 0xfe, 0, 10, 13, 10, 0x80]);
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('héllo\r\nworld\n', 'utf16le')]);
    const landed = async (): Promise<{ cwd: string; judged: Buffer[] }> => {
      const cwd = withFiles();
      const judged: Buffer[] = [];
      const w: Workflow = { ...boxed(), steps: boxed().steps.map(s => s.name === 'work' ? { ...s, gate: (c: string) => { judged.push(readFileSync(join(c, 'bin.dat')), readFileSync(join(c, 'wide.txt')), Buffer.from(execFileSync('git', ['cat-file', 'blob', `${workTree(c)}:bin.dat`], { cwd: c }))); return hasOut(c); } } : s) };
      await runStep(w, cwd);
      const ws = workspaceDir(cwd);
      writeFileSync(join(ws, 'out.txt'), 'x\n');
      writeFileSync(join(ws, 'bin.dat'), binary);
      writeFileSync(join(ws, 'wide.txt'), utf16);
      expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'next' });
      return { cwd, judged };
    };
    const blob = (cwd: string, path: string): Buffer => execFileSync('git', ['cat-file', 'blob', `HEAD:${path}`], { cwd });

    it('lands both byte for byte', async () => {
      const { cwd } = await landed();
      expect([blob(cwd, 'bin.dat'), blob(cwd, 'wide.txt')]).toEqual([binary, utf16]);
    });

    it('puts both in the tree the gate judges', async () => {
      const { judged } = await landed();
      expect(judged).toEqual([binary, utf16, binary]);
    });

    it('leaves the checkout clean after the land', async () => {
      const { cwd } = await landed();
      expect(git(cwd, 'status', '--porcelain')).toBe('');
      expect([readFileSync(join(cwd, 'bin.dat')), readFileSync(join(cwd, 'wide.txt'))]).toEqual([binary, utf16]);
    });
  });

  it('brings the work back unstaged, as the same edits on the host leave git status, a person\'s staging kept, the index fresh', async () => {
    const cwd = withFiles();
    const seen: string[] = [];
    const sh = (c: string, args: string[]): string => execFileSync('git', args, { cwd: c, encoding: 'utf-8' });
    const w: Workflow = { ...boxed(), steps: boxed().steps.map(s => s.name === 'work' ? { ...s, gate: (c: string) => { seen.push(sh(c, ['diff-files', '--name-only']), sh(c, ['status', '--porcelain'])); return hasOut(c); } } : s) };
    await runStep(w, cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    writeFileSync(join(ws, 'keep.txt'), 'two\n');
    rmSync(join(ws, 'old.txt'));
    writeFileSync(join(cwd, 'mine.txt'), 'a person\'s\n');
    git(cwd, 'add', 'mine.txt');
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'next' });
    const lines = (t: string): string[] => t.split('\n').filter(l => l && !l.includes('.xp/')).sort();
    // Plumbing reads the index's stat data: only the agent's edits differ.
    expect(lines(seen[0])).toEqual(['keep.txt', 'old.txt']);
    expect(lines(seen[1])).toEqual([' D old.txt', ' M keep.txt', '?? out.txt', 'A  mine.txt']);
  });

  it('keeps a failed attempt\'s work for the retry and lands both attempts\' files', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'half.txt'), 'h\n');
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(readFileSync(join(ws, 'half.txt'), 'utf-8')).toBe('h\n');
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'next' });
    expect(git(cwd, 'show', '--name-only', '--format=', 'HEAD').split('\n')).toEqual(expect.arrayContaining(['half.txt', 'out.txt']));
    expect(rows(cwd).map(r => r.split(' ').slice(1, 3).join(' '))).toEqual(['ready PASS', 'work FAIL:', 'work PASS']);
  });

  it('hands the next step the landed tree, and a file the tree dropped leaves the workspace', async () => {
    const cwd = withFiles();
    const w = boxed(undefined, c => { rmSync(join(c, 'keep.txt')); return 'Next.'; });
    await runStep(w, cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'next' });
    expect(readFileSync(join(ws, 'out.txt'), 'utf-8')).toBe('x\n');
    expect(existsSync(join(ws, 'keep.txt'))).toBe(false);
  });

  it('brings back over the checkout\'s own uncommitted changes: a file the context removed, an edit not staged', async () => {
    const cwd = withFiles();
    const w = boxed(c => { rmSync(join(c, 'old.txt'), { force: true }); writeFileSync(join(c, 'keep.txt'), 'edited, not staged\n'); return 'Write out.txt.'; });
    await runStep(w, cwd);
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'next' });
    expect(git(cwd, 'show', '--name-status', '--format=', 'HEAD').split('\n')).toEqual(expect.arrayContaining(['A\tout.txt', 'M\tkeep.txt', 'D\told.txt']));
    expect(readFileSync(join(cwd, 'keep.txt'), 'utf-8')).toBe('edited, not staged\n');
  });

  it('hands out the tree the step\'s context left', async () => {
    const cwd = withFiles();
    await runStep(boxed(c => { writeFileSync(join(c, 'ctx.txt'), 'c\n'); return 'Write out.txt.'; }), cwd);
    expect(readFileSync(join(workspaceDir(cwd), 'ctx.txt'), 'utf-8')).toBe('c\n');
  });

  it('fails the attempt with git\'s words when the workspace holds a repository of its own', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    mkdirSync(join(ws, 'sub'));
    execFileSync('git', ['init', '-q'], { cwd: join(ws, 'sub') });
    writeFileSync(join(ws, 'sub', 'a.txt'), 'a\n');
    // A workspace git cannot stage reads as the checkout's tree: an untouched try.
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 2 });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: workspace: .*sub/);
  });

  it('fails the attempt for a bare repository the workspace holds as plain files: a host git inside it would run its config', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    execFileSync('git', ['init', '-q', '--bare', 'zz.git'], { cwd: ws });
    const zz = { cwd: join(ws, 'zz.git') };
    execFileSync('git', ['update-ref', 'refs/heads/master', execFileSync('git', ['commit-tree', '-m', 'x', execFileSync('git', ['hash-object', '-w', '-t', 'tree', '/dev/null'], { ...zz, encoding: 'utf-8' }).trim()], { ...zz, encoding: 'utf-8' }).trim()], zz);
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: workspace: zz\.git is a repository inside the workspace/);
    expect(existsSync(join(cwd, 'zz.git'))).toBe(false);
  });

  it('lands a folder named like a repository that git would not read as one: HEAD without objects and refs', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    mkdirSync(join(ws, 'notes'));
    writeFileSync(join(ws, 'notes', 'HEAD'), 'x\n');
    writeFileSync(join(ws, 'notes', 'objects'), 'x\n');
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'next' });
  });

  it('fails the attempt for two chained links whose path climbs out through the first', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    mkdirSync(join(ws, 'deep', '1', '2'), { recursive: true });
    symlinkSync([1, 2, 3].map(() => '..').join('/'), join(ws, 'deep', '1', '2', 'x'));
    symlinkSync('deep/1/2/x/../outside/secret', join(ws, 'y'));
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: workspace: y links outside the project/);
  });

  it('lands chains of links that stay inside the project, as a library\'s versions keep them', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    mkdirSync(join(ws, 'lib'));
    writeFileSync(join(ws, 'lib', 'libfoo.so.1.2'), 'elf\n');
    symlinkSync('libfoo.so.1.2', join(ws, 'lib', 'libfoo.so.1'));
    symlinkSync('libfoo.so.1', join(ws, 'lib', 'libfoo.so'));
    mkdirSync(join(ws, 'v2'));
    symlinkSync('v2', join(ws, 'latest'));
    symlinkSync('latest', join(ws, 'current'));
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'next' });
  });

  it('fails the attempt for a link in the workspace that points outside the project, and keeps one inside it', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    symlinkSync('keep.txt', join(ws, 'inside'));
    symlinkSync('/etc/passwd', join(ws, 'outside'));
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: workspace: outside links outside the project \(\/etc\/passwd\) \(checks workspace\)(?: \(tree \w+\))?$/);
    rmSync(join(ws, 'outside'));
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'next' });
  });

  it('hands a new step the checkout\'s tree alone: what a gate\'s box command left there is no agent\'s work', async () => {
    const cwd = withFiles();
    // The ready gate's project command leaves a link out of the project and a stray file in the box's workspace.
    const w = boxed();
    w.steps[0].gate = () => { projectRun(cwd, 'ln -s /node_modules node_modules; echo x > stray.txt; mkdir -p deps; echo x > deps/built.js'); return gateOf([]); };
    expect(await runStep(w, cwd)).toMatchObject({ step: 'work' });
    const ws = workspaceDir(cwd);
    expect(lstatSync(join(ws, 'node_modules'), { throwIfNoEntry: false })).toBeUndefined();
    expect(existsSync(join(ws, 'stray.txt'))).toBe(false);
    // Ignored output (installed dependencies) stays for the box's commands.
    expect(existsSync(join(ws, 'deps', 'built.js'))).toBe(true);
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'next' });
    expect(git(cwd, 'ls-files', 'stray.txt', 'node_modules')).toBe('');
  });

  it('takes nothing a step\'s own gate left in the box into its retry: a real FAIL, then the work lands', async () => {
    const cwd = withFiles();
    const w = boxed();
    w.steps[1].gate = (dir: string) => { projectRun(dir, 'ln -s /node_modules node_modules; echo x > stray.txt'); return hasOut(dir); };
    expect(await runStep(w, cwd)).toMatchObject({ step: 'work' });
    // The gate's own writes are no change: an untouched try.
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 2 });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: out: out.txt missing/);
    const ws = workspaceDir(cwd);
    expect(lstatSync(join(ws, 'node_modules'), { throwIfNoEntry: false })).toBeUndefined();
    // The Stop hook's run of the same gate leaves nothing either.
    await runPart(w, cwd, 'work');
    expect(lstatSync(join(ws, 'node_modules'), { throwIfNoEntry: false })).toBeUndefined();
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'next' });
    expect(git(cwd, 'ls-files', 'stray.txt', 'node_modules')).toBe('');
  });

  it('fails a deterministic gate whose box command rewrites a tracked file, naming it: the commit never differs from what was judged', async () => {
    const cwd = withFiles();
    const w = boxed();
    w.steps[0].gate = (dir: string) => { projectRun(dir, 'echo formatted > keep.txt'); return gateOf([]); };
    const head = git(cwd, 'rev-parse', 'HEAD');
    expect(await runStep(w, cwd)).toEqual({ halt: expect.stringMatching(/^ready FAIL: gate wrote: keep\.txt /) as unknown });
    expect(git(cwd, 'rev-parse', 'HEAD')).toBe(head);
  });

  it('fails a lone agent\'s Stop-hook gate whose box command rewrites a tracked file, naming it', async () => {
    const cwd = withFiles();
    const w = boxed();
    w.steps[1].gate = (dir: string) => { projectRun(dir, 'echo formatted > keep.txt'); return hasOut(dir); };
    const handed = await runStep(w, cwd) as { promptFile: string };
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    const stop = await stopGate(w, JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.promptFile) }));
    expect(stop).toEqual({ code: 2, stderr: expect.stringMatching(/^gate wrote: keep\.txt /) as unknown });
    expect(readFileSync(join(workspaceDir(cwd), 'keep.txt'), 'utf-8')).toBe('one\n');
  });

  it('blames no gate for the agent\'s edits once the Stop hook stopped waiting on it: the agent has control again', async () => {
    const cwd = withFiles();
    const w = boxed();
    let release = (): void => {};
    const held = new Promise<void>(r => { release = r; });
    w.steps[1].gate = async (dir: string) => { await held; return hasOut(dir); };
    const handed = await runStep(w, cwd) as { promptFile: string };
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    // The run in this process, its pid a sleeper's: the hook sees it alive until it ends.
    const sleeper = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    let running: Promise<void> = Promise.resolve();
    const start = async (c: string, label: string): Promise<void> => { writeFileSync(partPidFile(c, label), String(sleeper.pid)); running = runPart(w, c, label); };
    try {
      const stop = await stopGate(w, JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.promptFile) }), { start, waitMs: 50 });
      expect(stop).toEqual({ code: 2, stderr: STILL_RUNNING });
      writeFileSync(join(workspaceDir(cwd), 'keep.txt'), 'the agent again\n');
      release();
      await running;
    } finally { sleeper.kill(); }
    const verdict = JSON.parse(readFileSync(join(scratchDir(cwd), 'part-work.json'), 'utf-8')) as { checks: { id: string }[] };
    expect(verdict.checks.map(c => c.id)).not.toContain('gate wrote');
  });

  it('never reuses a Stop-hook PASS whose workspace the agent changed during the gate: the settle wipes the edit, verify judges again', async () => {
    const cwd = withFiles();
    const w = boxed();
    let runs = 0;
    let release = (): void => {};
    const held = new Promise<void>(r => { release = r; });
    // The gate's box command reads the live workspace after a long build.
    w.steps[1].gate = async (dir: string) => { if (++runs === 1) await held; return gateOf([{ id: 'out', status: projectRun(dir, 'test -f out.txt').code === 0 ? 'PASS' : 'FAIL', message: 'out.txt missing' }]); };
    const handed = await runStep(w, cwd) as { promptFile: string };
    const input = JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.promptFile) });
    const sleeper = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    let running: Promise<void> = Promise.resolve();
    const start = async (c: string, label: string): Promise<void> => { writeFileSync(partPidFile(c, label), String(sleeper.pid)); running = runPart(w, c, label); };
    try {
      expect(await stopGate(w, input, { start, waitMs: 50 })).toEqual({ code: 2, stderr: STILL_RUNNING });
      // Against STILL_RUNNING's words the agent writes out.txt while the gate runs: the gate sees it, the settle wipes it.
      writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
      release();
      await running;
    } finally { sleeper.kill(); }
    expect(await stopGate(w, input, { start, waitMs: 50 })).toEqual({ code: 0, stderr: '' });
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'work' });
    expect(runs).toBe(2);
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: out: out.txt missing/);
    expect(git(cwd, 'log', '--format=%s')).not.toContain('work');
  });

  it("a relayed verb never syncs the workspace while a gate's run writes it: its partial output stays out of the checkout", async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const sleeper = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    writeFileSync(partPidFile(cwd, 'work'), String(sleeper.pid));
    writeFileSync(join(workspaceDir(cwd), 'junit.xml'), '<partial/>\n');
    const cli = join(tempDir('xp-cli-'), 'cli.mjs');
    writeFileSync(cli, `process.stderr.write(${JSON.stringify(STILL_RUNNING + '\n')}); process.exit(2);`);
    const dir = relayDir(cwd);
    for (const d of ['req', 'res']) mkdirSync(join(dir, d), { recursive: true });
    writeFileSync(join(dir, 'req', 'req-poll.json'), JSON.stringify({ argv: ['stop-gate', '--no-wait'], stdin: '{}' }));
    let stop = false;
    const served = serve(boxed(), cwd, [process.execPath, cli], () => stop);
    try { await until(() => existsSync(join(dir, 'res', 'code-poll')), 'the poll answered'); } finally { stop = true; await served; sleeper.kill(); }
    expect(existsSync(join(cwd, 'junit.xml'))).toBe(false);
  });

  it("a relay's poll, which waits for nothing, marks the run outlived only when the in-box client says it is one of its last", async () => {
    const cwd = withFiles();
    const w = boxed();
    const handed = await runStep(w, cwd) as { promptFile: string };
    const input = JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.promptFile) });
    const sleeper = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    const start = async (c: string, label: string): Promise<void> => { writeFileSync(partPidFile(c, label), String(sleeper.pid)); };
    const outlived = join(scratchDir(cwd), 'part-work.outlived');
    try {
      expect(await stopGate(w, input, { start, waitMs: 0 })).toEqual({ code: 2, stderr: STILL_RUNNING });
      expect(existsSync(outlived)).toBe(false);
      expect(await stopGate(w, input, { start, waitMs: 0, last: true })).toEqual({ code: 2, stderr: STILL_RUNNING });
      expect(existsSync(outlived)).toBe(true);
    } finally { sleeper.kill(); }
  });

  it('compares every gate of a verify with the tree before the first: a file one gate leaves is new to the next', async () => {
    const cwd = withFiles();
    const report = (text: string) => (dir: string) => { projectRun(dir, `echo ${text} > report.json`); return gateOf([]); };
    const w: Workflow = {
      name: 'xp', brief: toyBrief('pair'), sandbox: () => ({ image: 'x' }),
      steps: [
        { name: 'ready', gate: () => gateOf([]) },
        { name: 'pair', parts: [
          { name: 'a', agent: 'toy', context: () => 'A.', gate: report('a') },
          { name: 'b', agent: 'toy', context: () => 'B.', gate: report('b') },
        ] },
      ],
    };
    expect(await runStep(w, cwd)).toMatchObject({ step: 'pair' });
    expect(await runStep(w, cwd, { verify: true })).toEqual({ done: true });
    expect(rows(cwd).filter(r => r.includes('gate wrote'))).toEqual([]);
  });

  it('sets the workspace back to the judged tree after a gate: a gate rewriting a tracked file fails, naming it, and lands nothing of it', async () => {
    const cwd = withFiles();
    const w = boxed();
    w.steps[1].gate = (dir: string) => { projectRun(dir, 'echo rewritten > keep.txt; rm old.txt'); return hasOut(dir); };
    expect(await runStep(w, cwd)).toMatchObject({ step: 'work' });
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: gate wrote: keep\.txt, old\.txt changed/);
    expect(readFileSync(join(ws, 'keep.txt'), 'utf-8')).toBe('one\n');
    expect(existsSync(join(ws, 'old.txt'))).toBe(true);
    expect(git(cwd, 'log', '--format=%s')).not.toContain('work');
  });

  it('never sets back a sibling\'s work: a part\'s Stop-hook gate keeps what another dispatched agent saves meanwhile, and the stop reads one tree', async () => {
    const cwd = withFiles();
    const ws = workspaceDir(cwd);
    const w: Workflow = {
      name: 'xp', brief: toyBrief('pair'), sandbox: () => ({ image: 'x' }),
      steps: [
        { name: 'ready', gate: () => gateOf([]) },
        { name: 'pair', parts: [
          // Part b's agent edits a tracked file and adds one while a's gate runs.
          { name: 'a', agent: 'toy', context: () => 'A.', gate: () => { writeFileSync(join(ws, 'keep.txt'), 'b edited\n'); writeFileSync(join(ws, 'b.txt'), 'b\n'); return gateOf([{ id: 'a', status: 'FAIL', message: 'no' }]); } },
          { name: 'b', agent: 'toy', context: () => 'B.', gate: () => gateOf([]) },
        ] },
      ],
    };
    const handed = await runStep(w, cwd) as { parts: { part: string; promptFile: string }[] };
    const before = leftTree(w, cwd);
    const input = JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.parts.find(p => p.part === 'a')!.promptFile) });
    expect((await stopGate(w, input)).code).toBe(2);
    expect(readFileSync(join(ws, 'keep.txt'), 'utf-8')).toBe('b edited\n');
    expect(existsSync(join(ws, 'b.txt'))).toBe(true);
    // The stop's row names the tree its tier test read, before the sibling moved the workspace.
    expect(rows(cwd).filter(r => r.includes(' pair/a FAIL')).at(-1)).toMatch(new RegExp(`\\(tree ${before}\\)$`));
  });

  it('halts on a person\'s commit under a hand-out; dropping the hand-out keeps the commit and brings the agent\'s work back as any start does', async () => {
    const cwd = withFiles();
    expect(await runStep(boxed(), cwd)).toMatchObject({ step: 'work' });
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'stray.txt'), 'x\n');
    symlinkSync('/etc/passwd', join(ws, 'outside'));
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    // The person moves HEAD and drops the hand-out to keep the commit: the next hand-out is a fresh start, no retry.
    writeFileSync(join(cwd, 'person.txt'), 'p\n');
    git(cwd, 'add', 'person.txt');
    git(cwd, 'commit', '-q', '-m', 'person');
    expect(await runStep(boxed(), cwd)).toEqual({ halt: expect.stringContaining('HEAD moved during work: ') });
    git(cwd, 'update-ref', '-d', 'refs/worktree/xp/handout');
    rmSync(join(ws, 'outside'));
    expect(await runStep(boxed(), cwd)).toMatchObject({ step: 'work', attempt: 1 });
    expect(git(cwd, 'log', '-1', '--format=%s')).toBe('person');
    expect(existsSync(join(cwd, 'stray.txt'))).toBe(true);
  });

  it('kills what an agent left running in the box before every gate', async () => {
    const runtime = fakeRuntime();
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    await runStep(boxed(), cwd, { verify: true });
    expect(runtime.calls().filter(c => c[0] === 'exec' && (c.at(-1) ?? '').includes('/proc/1/task/1/children')).length).toBeGreaterThan(0);
  });

  // A subagents folder of session s in project p of the private home, holding one transcript.
  const subagents = (cwd: string, p: string, s: string): string => {
    const sub = join(boxHome(cwd), '.claude', 'projects', p, s, 'subagents');
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, 'agent-1.jsonl'), `${s} demo`);
    return sub;
  };
  // The one folder a land kept transcripts in, named by brief, step and UTC time.
  const keptDir = (cwd: string): string => {
    const kept = readdirSync(join(scratchDir(cwd), 'transcripts'));
    expect(kept).toEqual([expect.stringMatching(/^01-x-work-\d{8}T\d{6}Z$/)]);
    return join(scratchDir(cwd), 'transcripts', kept[0]);
  };

  it('moves subagents\' transcripts out of the private home when a step lands and clears file history and todos, keeps shell snapshots (the plugin bin on PATH), never through a link', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const sub = subagents(cwd, 'p', 's1');
    for (const d of ['file-history', 'todos', 'shell-snapshots']) { mkdirSync(join(boxHome(cwd), '.claude', d, 's1'), { recursive: true }); writeFileSync(join(boxHome(cwd), '.claude', d, 's1', 'f'), 'demo'); }
    const host = tempDir('xp-host-');
    mkdirSync(join(host, 's9', 'subagents'), { recursive: true });
    symlinkSync(host, join(boxHome(cwd), '.claude', 'projects', 'planted'));
    writeFileSync(join(boxHome(cwd), '.claude', 'projects', 'p', 's1.jsonl'), 'main');
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    await runStep(boxed(), cwd, { verify: true });
    expect(existsSync(sub)).toBe(false);
    expect(readFileSync(join(keptDir(cwd), 'p', 's1', 'agent-1.jsonl'), 'utf-8')).toBe('s1 demo');
    for (const d of ['file-history', 'todos']) expect(existsSync(join(boxHome(cwd), '.claude', d))).toBe(false);
    expect(existsSync(join(boxHome(cwd), '.claude', 'shell-snapshots', 's1', 'f'))).toBe(true);
    expect(existsSync(join(host, 's9', 'subagents'))).toBe(true);
    expect(existsSync(join(boxHome(cwd), '.claude', 'projects', 'p', 's1.jsonl'))).toBe(true);
  });

  it('moves Codex\'s sessions and opencode\'s data out when a step lands, their logins left in the home', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const home = boxHome(cwd);
    const put = (f: string, text: string): void => { mkdirSync(join(home, f, '..'), { recursive: true }); writeFileSync(join(home, f), text); };
    put('.codex/sessions/2026/11/09/rollout-1.jsonl', 'codex demo');
    put('.codex/history.jsonl', 'asked');
    put('.codex/auth.json', '{"box":"own"}');
    put('.local/share/opencode/opencode.db', 'opencode demo');
    put('.local/share/opencode/snapshot/s1', 'snap');
    put('.local/share/opencode/auth.json', '{"box":"own"}');
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    await runStep(boxed(), cwd, { verify: true });
    expect(readFileSync(join(keptDir(cwd), 'codex', '2026', '11', '09', 'rollout-1.jsonl'), 'utf-8')).toBe('codex demo');
    expect(readFileSync(join(keptDir(cwd), 'opencode', 'opencode.db'), 'utf-8')).toBe('opencode demo');
    for (const f of ['.codex/sessions', '.codex/history.jsonl', '.local/share/opencode/opencode.db', '.local/share/opencode/snapshot']) expect(existsSync(join(home, f))).toBe(false);
    for (const f of ['.codex/auth.json', '.local/share/opencode/auth.json']) expect(readFileSync(join(home, f), 'utf-8')).toBe('{"box":"own"}');
    expect(existsSync(join(keptDir(cwd), 'opencode', 'auth.json'))).toBe(false);
  });

  it('lands over a file the agent left where a harness folder belongs, the other harnesses cleaned', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const sub = subagents(cwd, 'p', 's1');
    for (const f of ['.codex']) { rmSync(join(boxHome(cwd), f), { recursive: true, force: true }); writeFileSync(join(boxHome(cwd), f), 'x'); }
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'next' });
    expect(existsSync(sub)).toBe(false);
    expect(git(cwd, 'log', '-1', '--format=%s')).toContain('work');
  });

  it('lands over a file the agent left at the stage\'s name, its transcripts kept', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    subagents(cwd, 'p', 's1');
    writeFileSync(join(boxHome(cwd), '.xp-engine-keep'), 'x');
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'next' });
    expect(readFileSync(join(keptDir(cwd), 'p', 's1', 'agent-1.jsonl'), 'utf-8')).toBe('s1 demo');
  });

  it('keeps the next land\'s transcripts over a read-only folder the agent left in a stage', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const left = join(boxHome(cwd), '.xp-engine-keep', 'p', 's1');
    mkdirSync(join(left, 'subagents'), { recursive: true });
    writeFileSync(join(left, 'subagents', 'old.jsonl'), 'old');
    chmodSync(left, 0o555);
    subagents(cwd, 'p', 's1');
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    try {
      expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'next' });
      expect(existsSync(join(keptDir(cwd), 'p', 's1', 'agent-1.jsonl'))).toBe(true);
    } finally { if (existsSync(left)) chmodSync(left, 0o755); }
  });

  it('keeps the transcripts of two sessions in one step, each under its own session', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    subagents(cwd, 'p', 's1');
    subagents(cwd, 'p', 's2');
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    await runStep(boxed(), cwd, { verify: true });
    for (const s of ['s1', 's2']) expect(readFileSync(join(keptDir(cwd), 'p', s, 'agent-1.jsonl'), 'utf-8')).toBe(`${s} demo`);
  });

  it('still clears the private home and lands when the transcripts cannot be moved', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const sub = subagents(cwd, 'p', 's1');
    writeFileSync(join(scratchDir(cwd), 'transcripts'), 'not a folder');
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'next' });
    expect(existsSync(sub)).toBe(false);
  });

  it('fills the workspace from the checkout when the sandbox starts with nothing handed out', () => {
    const cwd = withFiles();
    expect(readFileSync(join(workspaceDir(cwd), 'keep.txt'), 'utf-8')).toBe('one\n');
  });

  it('starts the box under a global git template holding only hooks: the head repository gets its info/exclude, no template hook', () => {
    const t = tempDir('xp-template-');
    mkdirSync(join(t, 'tpl', 'hooks'), { recursive: true });
    writeFileSync(join(t, 'tpl', 'hooks', 'pre-commit'), '#!/bin/sh\n');
    writeFileSync(join(t, 'gitconfig'), `[init]\n\ttemplateDir = ${join(t, 'tpl')}\n[user]\n\tname = t\n\temail = t@t\n`);
    const was = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = join(t, 'gitconfig');
    try {
      const cwd = withFiles();
      expect([existsSync(join(headRepo(cwd), 'info', 'exclude')), existsSync(join(headRepo(cwd), 'hooks', 'pre-commit'))]).toEqual([true, false]);
    } finally { if (was === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = was; }
  });

  it('fills the workspace from the checkout when the sandbox starts under a hand-out of an earlier HEAD (a branch reset after a run)', () => {
    const cwd = withFiles();
    recordHandout({ name: 'xp' }, cwd, 'work', { brief: join(cwd, 'brief', '01-x.md'), dispatched: [] });
    writeFileSync(join(cwd, 'later.txt'), 'l\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'later');
    removeTree(workspaceDir(cwd));
    startSandbox(boxed(), cwd, ROOT);
    expect(readFileSync(join(workspaceDir(cwd), 'later.txt'), 'utf-8')).toBe('l\n');
  });

  it('fills a fresh workspace before the container starts, so a mount inside a tracked folder leaves it the host\'s', () => {
    const cwd = repo();
    mkdirSync(join(cwd, '.xp', 'sessions'), { recursive: true });
    writeFileSync(join(cwd, '.xp', 'index.md'), 'i\n');
    writeFileSync(join(cwd, '.gitignore'), '.xp/sessions/\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'xp');
    startSandbox({ ...boxed(), sandbox: () => ({ image: 'x', mounts: ['.xp/sessions'] }) }, cwd, tempDir('xp-plugin-'));
    expect(readFileSync(join(workspaceDir(cwd), '.xp', 'index.md'), 'utf-8')).toBe('i\n');
  });

  it('runs a relayed verb on the agent\'s files and hands its writes back: a file it writes reaches the workspace', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    writeFileSync(join(workspaceDir(cwd), 'input.json'), 'agent\n');
    const cli = join(tempDir('xp-cli-'), 'cli.mjs');
    writeFileSync(cli, "import { readFileSync, writeFileSync } from 'node:fs'; process.stdout.write(readFileSync('input.json', 'utf-8')); writeFileSync('output.log', 'recorded\\n');");
    for (const d of ['req', 'res']) mkdirSync(join(relayDir(cwd), d), { recursive: true });
    process.env.XP_RELAY = relayDir(cwd);
    let stop = false;
    const served = serve(boxed(), cwd, [process.execPath, cli], () => stop);
    let out = '';
    try {
      expect(await relay(['probe', '--record'], { stdin: '', out: s => { out += s; }, err: () => undefined })).toBe(0);
    } finally { stop = true; await served; delete process.env.XP_RELAY; }
    expect(out).toBe('agent\n');
    expect(readFileSync(join(workspaceDir(cwd), 'output.log'), 'utf-8')).toBe('recorded\n');
  });

  it('answers a relayed verb only once the hand-out after it is done: a commit on the host shows in the box when the verb returns', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    writeFileSync(join(cwd, 'keep.txt'), 'fixed\n');
    git(cwd, 'commit', '-q', '-am', 'fix');
    const cli = join(tempDir('xp-cli-'), 'cli.mjs');
    writeFileSync(cli, '');
    for (const d of ['req', 'res']) mkdirSync(join(relayDir(cwd), d), { recursive: true });
    // The box's client in its own process, as in a session: asks, waits for the answer's code, then reads the workspace at once.
    const dir = relayDir(cwd);
    const box = `const fs = require('fs'); fs.writeFileSync('${dir}/req/req-box.json', JSON.stringify({ argv: ['report'], stdin: '' }));
      const t = setInterval(() => { if (fs.existsSync('${dir}/res/code-box')) { clearInterval(t); process.stdout.write(fs.readFileSync('${join(workspaceDir(cwd), 'keep.txt')}', 'utf-8')); } }, 5);`;
    const client = spawn(process.execPath, ['-e', box], { stdio: ['ignore', 'pipe', 'ignore'] });
    let seen = '';
    client.stdout.on('data', (b: Buffer) => { seen += b.toString(); });
    const exited = new Promise(r => client.on('close', r));
    let stop = false;
    const served = serve(boxed(), cwd, [process.execPath, cli], () => stop);
    try { await exited; } finally { stop = true; await served; }
    expect(seen).toBe('fixed\n');
  });

  it('brings back a same-size rewrite made in the second the workspace\'s index was written: the copy keeps its mtime, so git still checks the content', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    const restore = racyRewrite(cwd, workspaceDir(cwd), join(scratchDir(cwd), 'workspace.sha1.index'), 'keep.txt', 'two\n');
    try {
      expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'next' });
    } finally { restore(); }
    expect(readFileSync(join(cwd, 'keep.txt'), 'utf-8')).toBe('two\n');
  });

  it('syncs nothing while a detached step runs: the step writes the checkout, a bring-back would put the workspace\'s older tree over it', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    writeFileSync(join(cwd, 'output.log'), 'r0\nr1\n');
    writeFileSync(join(scratchDir(cwd), 'bg.pid'), String(process.pid));
    const cli = join(tempDir('xp-cli-'), 'cli.mjs');
    writeFileSync(cli, "process.stdout.write('PENDING\\n');");
    for (const d of ['req', 'res']) mkdirSync(join(relayDir(cwd), d), { recursive: true });
    process.env.XP_RELAY = relayDir(cwd);
    let stop = false;
    const served = serve(boxed(), cwd, [process.execPath, cli], () => stop);
    try {
      expect(await relay(['step', '--verify', '--bg'], { stdin: '', out: () => undefined, err: () => undefined })).toBe(0);
    } finally { stop = true; await served; delete process.env.XP_RELAY; rmSync(join(scratchDir(cwd), 'bg.pid'), { force: true }); }
    expect(readFileSync(join(cwd, 'output.log'), 'utf-8')).toBe('r0\nr1\n');
    expect(existsSync(join(workspaceDir(cwd), 'output.log'))).toBe(false);
  });

  it('syncs nothing during an in-process verify: a file a late box process writes and asks the relay to bring in stays out of the commit', async () => {
    const cwd = withFiles();
    const dir = relayDir(cwd);
    for (const d of ['req', 'res']) mkdirSync(join(dir, d), { recursive: true });
    // The gate stands in for a box process alive past the sweep: it writes the workspace, then sends a refused verb.
    const gate = async (c: string) => {
      if (existsSync(join(c, 'out.txt'))) {
        writeFileSync(join(workspaceDir(c), 'late.txt'), 'unjudged\n');
        writeFileSync(join(dir, 'req', 'req-late.json'), JSON.stringify({ argv: ['run'], stdin: '' }));
        await until(() => existsSync(join(dir, 'res', 'code-late')), 'the request answered');
      }
      return hasOut(c);
    };
    const w: Workflow = { ...boxed(), steps: boxed().steps.map(s => s.name === 'work' ? { ...s, gate } : s) };
    await runStep(w, cwd);
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    let stop = false;
    const served = serve(w, cwd, ['true'], () => stop);
    try { expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'next' }); } finally { stop = true; await served; }
    expect(git(cwd, 'show', '--name-only', '--format=', 'HEAD')).not.toContain('late.txt');
  });

  it('hands a gate\'s own writes out, so a later bring-back keeps them', async () => {
    const cwd = withFiles();
    const w = boxed();
    const scoring = { ...w, steps: w.steps.map(s => s.name === 'work' ? { ...s, gate: (c: string) => { writeFileSync(join(c, 'score.json'), '{}\n'); return gateOf([]); } } : s) };
    await runStep(scoring, cwd);
    await runPart(scoring, cwd, 'work');
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    expect(bringBack(scoring, cwd)).toEqual([]);
    expect(existsSync(join(cwd, 'score.json'))).toBe(true);
    expect(existsSync(join(cwd, 'out.txt'))).toBe(true);
  });

  it('refreshes the workspace before a deterministic gate, which runs the checkout\'s tree inside', async () => {
    const cwd = withFiles();
    writeFileSync(join(cwd, 'marker'), 'm\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'marker');
    const inside = (c: string) => gateOf([{ id: 'marker', status: run(c, ['test', '-f', 'marker']).code === 0 ? 'PASS' : 'FAIL', message: 'no marker inside' }]);
    expect(await runStep({ ...boxed(), steps: [{ name: 'ready', gate: inside }, ...boxed().steps.slice(1)] }, cwd)).toMatchObject({ step: 'work' });
  });

  it('refreshes the workspace after a fallback, so its gate runs the fallback\'s tree inside', async () => {
    const cwd = withFiles();
    const inside = (c: string) => gateOf([{ id: 'out', status: run(c, ['test', '-f', 'out.txt']).code === 0 ? 'PASS' : 'FAIL', message: 'no out.txt inside' }]);
    const w = boxed();
    const work = { ...w.steps[1], gate: inside, fallback: (c: string) => writeFileSync(join(c, 'out.txt'), 'f\n') };
    const fw = { ...w, steps: [w.steps[0], work, w.steps[2]] };
    let r = await runStep(fw, cwd);
    for (let i = 0; i < 9 && 'step' in r && r.step === 'work'; i++) r = await runStep(fw, edited(cwd), { verify: true });
    expect(r).toMatchObject({ step: 'next' });
    expect(rows(cwd).at(-1)).toMatch(/ work PASS: fallback$/);
  });

  it('shows the landed tree in the workspace once the workflow is done, what its last step wrote included', async () => {
    const cwd = withFiles();
    const w = boxed();
    const last = { name: 'next', gate: (c: string) => { writeFileSync(join(c, 'report.md'), 'r\n'); return gateOf([]); } };
    const done = { ...w, steps: [w.steps[0], w.steps[1], last] };
    await runStep(done, cwd);
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    expect(await runStep(done, cwd, { verify: true })).toEqual({ done: true });
    expect(readFileSync(join(workspaceDir(cwd), 'report.md'), 'utf-8')).toBe('r\n');
  });

  it('brings back an agent\'s work with no hand-out pending: an agent the session dispatches at a human halt', async () => {
    const cwd = withFiles();
    const w = boxed();
    const done = { ...w, steps: [w.steps[0], w.steps[1], { name: 'next', gate: () => gateOf([]) }] };
    await runStep(done, cwd);
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    expect(await runStep(done, cwd, { verify: true })).toEqual({ done: true });
    writeFileSync(join(workspaceDir(cwd), 'rework.txt'), 'agent\n');
    expect(bringBack(done, cwd)).toEqual([]);
    expect(readFileSync(join(cwd, 'rework.txt'), 'utf-8')).toBe('agent\n');
  });

  it('keeps what only the checkout changed when it brings back with no hand-out pending', async () => {
    const cwd = withFiles();
    const w = boxed();
    const done = { ...w, steps: [w.steps[0], w.steps[1], { name: 'next', gate: () => gateOf([]) }] };
    await runStep(done, cwd);
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    await runStep(done, cwd, { verify: true });
    writeFileSync(join(cwd, 'keep.txt'), 'human\n');
    expect(bringBack(done, cwd)).toEqual([]);
    expect(readFileSync(join(cwd, 'keep.txt'), 'utf-8')).toBe('human\n');
  });

  it('brings nothing back under a hand-out of another HEAD', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    writeFileSync(join(cwd, 'later.txt'), 'l\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'later');
    expect(bringBack(boxed(), cwd)).toEqual([]);
    expect(existsSync(join(cwd, 'out.txt'))).toBe(false);
  });

  // A sync another process is in: a detached sleep's pid in the lock, its holder dying without removing it.
  const heldFor = (cwd: string, seconds: number): void => {
    const pid = spawnSync('sh', ['-c', `sleep ${seconds} >/dev/null 2>&1 & echo $!`], { encoding: 'utf-8' }).stdout.trim();
    writeFileSync(join(scratchDir(cwd), 'workspace.lock'), pid);
  };

  it('brings back only once another process\'s sync of the workspace ended, taking over a lock its holder left', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    heldFor(cwd, 1);
    const started = Date.now();
    expect(bringBack(boxed(), cwd)).toEqual([]);
    expect(Date.now() - started).toBeGreaterThan(700);
    expect(readFileSync(join(cwd, 'out.txt'), 'utf-8')).toBe('x\n');
    expect(existsSync(join(scratchDir(cwd), 'workspace.lock'))).toBe(false);
  });

  it('hands out only once another process\'s sync of the workspace ended', async () => {
    const cwd = withFiles();
    writeFileSync(join(cwd, 'new.txt'), 'n\n');
    heldFor(cwd, 1);
    const started = Date.now();
    handOut(boxed(), cwd);
    expect(Date.now() - started).toBeGreaterThan(700);
    expect(readFileSync(join(workspaceDir(cwd), 'new.txt'), 'utf-8')).toBe('n\n');
    expect(existsSync(join(scratchDir(cwd), 'workspace.lock'))).toBe(false);
  });

  it('exports a commit\'s tree as a plain directory for the callback, removed after', async () => {
    const cwd = withFiles();
    writeFileSync(join(cwd, 'keep.txt'), 'dirty\n');
    let seen = '';
    const files = await exportTree(cwd, 'HEAD', dir => { seen = dir; return readdirSync(dir).sort(); });
    expect(files).toEqual(['.gitignore', 'brief', 'keep.txt', 'old.txt']);
    expect(existsSync(seen)).toBe(false);
  });

  it('fills an export where the box cannot write: under no folder the box mounts', async () => {
    const runtime = fakeRuntime();
    const cwd = withFiles();
    const box = runtime.calls().find(c => c[0] === 'run' && c.includes('sleep')) as string[];
    const sources = box.flatMap((a, i) => (box[i - 1] === '-v' && a.includes(':') ? [a.split(':')[0]] : [])).filter(m => m.startsWith('/'));
    const dir = await exportTree(cwd, 'HEAD', d => d);
    expect(sources.filter(m => dir.startsWith(`${m}/`))).toEqual([]);
  });
});

describe('dontChangeEver in a sandbox', () => {
  it('puts a listed file back in the workspace the box reads too, and leaves a listed file HEAD lacks alone', async () => {
    const cwd = withFiles();
    const seen: string[] = [];
    const w = boxed();
    w.dontChangeEver = () => ['keep.txt', 'new.txt'];
    w.steps[1].gate = c => { const ws = workspaceDir(c); seen.push(`${readFileSync(join(ws, 'keep.txt'), 'utf-8')}|${existsSync(join(ws, 'new.txt'))}`); return hasOut(c); };
    await runStep(w, cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'keep.txt'), 'tampered\n');
    writeFileSync(join(ws, 'new.txt'), 'new\n');
    writeFileSync(join(ws, 'out.txt'), 'done\n');
    await runStep(w, cwd, { verify: true });
    expect(seen).toEqual(['one\n|true']);
    expect(readFileSync(join(cwd, 'keep.txt'), 'utf-8')).toBe('one\n');
  });
  it('fails the gate on a listed file HEAD lacks that the box adds: the project file that switches the sandbox never lands', async () => {
    const cwd = withFiles();
    const w = boxed();
    w.dontChangeEver = () => ['notes.json'];
    await runStep(w, cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'notes.json'), '{"sandbox": false}\n');
    writeFileSync(join(ws, 'out.txt'), 'done\n');
    const r = await runStep(w, cwd, { verify: true }) as { promptFile: string };
    expect(readFileSync(r.promptFile, 'utf-8')).toContain('put back: notes.json added under a path no step changes');
    expect(git(cwd, 'ls-tree', '--name-only', 'HEAD')).not.toContain('notes.json');
  });
  it('fails the gate on a file the box added under a folder no step changes', async () => {
    const cwd = withFiles();
    mkdirSync(join(cwd, 'infra'));
    writeFileSync(join(cwd, 'infra', 'a'), 'a\n');
    execFileSync('git', ['add', '-A'], { cwd });
    execFileSync('git', ['commit', '-q', '-m', 'infra'], { cwd });
    const w = boxed();
    w.dontChangeEver = () => ['infra'];
    await runStep(w, cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'infra', 'new.sh'), 'x\n');
    writeFileSync(join(ws, 'out.txt'), 'done\n');
    const r = await runStep(w, cwd, { verify: true }) as { promptFile: string };
    expect(readFileSync(r.promptFile, 'utf-8')).toContain('put back: infra/new.sh added under a path no step changes');
    expect(existsSync(join(cwd, 'infra', 'new.sh'))).toBe(true);
  });
});

describe('bring-back keeps what only the checkout changed since the hand-out', () => {
  // `work` handed out and pending at HEAD, its tree in the workspace.
  const handedOut = async (): Promise<string> => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    return cwd;
  };

  it('keeps a file the checkout wrote after the hand-out that the workspace never had', async () => {
    const cwd = await handedOut();
    writeFileSync(join(cwd, 'out.json'), '{}\n');
    expect(bringBack(boxed(), cwd)).toEqual([]);
    handOut(boxed(), cwd, true);
    expect(existsSync(join(cwd, 'out.json'))).toBe(true);
  });

  it('keeps the checkout\'s file when both sides changed it since the hand-out', async () => {
    const cwd = await handedOut();
    writeFileSync(join(cwd, 'keep.txt'), 'checkout\n');
    writeFileSync(join(workspaceDir(cwd), 'keep.txt'), 'workspace\n');
    expect(bringBack(boxed(), cwd)).toEqual([]);
    expect(readFileSync(join(cwd, 'keep.txt'), 'utf-8')).toBe('checkout\n');
  });

  it('keeps a checkout-only file and deletion through a retry hand-out and a second bring-back, the workspace given them', async () => {
    const cwd = await handedOut();
    writeFileSync(join(cwd, 'out.json'), '{}\n');
    rmSync(join(cwd, 'old.txt'));
    expect(bringBack(boxed(), cwd)).toEqual([]);
    handOut(boxed(), cwd, true);
    expect(existsSync(join(workspaceDir(cwd), 'out.json'))).toBe(true);
    expect(bringBack(boxed(), cwd)).toEqual([]);
    expect(existsSync(join(cwd, 'out.json'))).toBe(true);
    expect(existsSync(join(cwd, 'old.txt'))).toBe(false);
  });

  it('hands out again after the engine\'s own file changed in the checkout since a bring-back', async () => {
    const cwd = await handedOut();
    mkdirSync(join(cwd, '.xp'), { recursive: true });
    writeFileSync(join(cwd, '.xp', 'usage.tsv'), 'one\n');
    handOut(boxed(), cwd);
    expect(readFileSync(join(workspaceDir(cwd), '.xp', 'usage.tsv'), 'utf-8')).toBe('one\n');
    expect(bringBack(boxed(), cwd)).toEqual([]);
    writeFileSync(join(cwd, '.xp', 'usage.tsv'), 'one\ntwo\n');
    handOut(boxed(), cwd, true);
    expect(readFileSync(join(workspaceDir(cwd), '.xp', 'usage.tsv'), 'utf-8')).toBe('one\ntwo\n');
  });

  it('keeps a checkout-only file through two bring-backs in a row', async () => {
    const cwd = await handedOut();
    writeFileSync(join(cwd, 'out.json'), '{}\n');
    expect(bringBack(boxed(), cwd)).toEqual([]);
    expect(bringBack(boxed(), cwd)).toEqual([]);
    expect(existsSync(join(cwd, 'out.json'))).toBe(true);
  });

  it('keeps a deletion only the checkout made', async () => {
    const cwd = await handedOut();
    rmSync(join(cwd, 'old.txt'));
    expect(bringBack(boxed(), cwd)).toEqual([]);
    expect(existsSync(join(cwd, 'old.txt'))).toBe(false);
  });
});

describe("a step's starting tree", () => {
  it('reads the work tree with untracked files in and .xp/ and ignored files out', () => {
    const cwd = repo();
    writeFileSync(join(cwd, '.gitignore'), 'deps/\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'ignore');
    const before = workTree(cwd);
    mkdirSync(join(cwd, 'deps'));
    writeFileSync(join(cwd, 'deps', 'lib.js'), 'dep\n');
    mkdirSync(join(cwd, '.xp'), { recursive: true });
    writeFileSync(join(cwd, '.xp', 'note.md'), 'n\n');
    expect(workTree(cwd)).toBe(before);
    writeFileSync(join(cwd, 'mine.txt'), 'a person\n');
    expect(git(cwd, 'ls-tree', '-r', '--name-only', workTree(cwd))).toContain('mine.txt');
  });

  it('takes the start tree again after a halt', async () => {
    const cwd = repo();
    const w = { ...boxed(), sandbox: undefined };
    await runStep(w, cwd);
    const first = pendingHandout(cwd)?.tree;
    expect(await runStep(w, edited(cwd), { verify: true })).toMatchObject({ step: 'work' });
    expect(pendingHandout(cwd)?.tree).toBe(first);
    // The step's halt: its tries spent.
    let r = await runStep(w, edited(cwd), { verify: true });
    for (let i = 0; i < 10 && 'step' in r; i++) r = await runStep(w, edited(cwd), { verify: true });
    expect(r).toMatchObject({ halt: expect.stringContaining('spent its tries') });
    writeFileSync(join(cwd, 'person.txt'), 'fixed by hand\n');
    await runStep(w, cwd);
    expect(pendingHandout(cwd)?.tree).not.toBe(first);
    expect(git(cwd, 'ls-tree', '-r', '--name-only', pendingHandout(cwd)?.tree as string)).toContain('person.txt');
  });

  it('records the tree a retry starts from when the hand-out held none (an older engine\'s, or after a halt), as it records the brief', async () => {
    const cwd = repo();
    const w = { ...boxed(), sandbox: undefined };
    await runStep(w, cwd);
    const { tree: _, ...old } = pendingHandout(cwd)!;
    git(cwd, 'update-ref', 'refs/worktree/xp/handout', execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd, input: JSON.stringify(old), encoding: 'utf-8' }).trim());
    expect(await runStep(w, edited(cwd), { verify: true })).toMatchObject({ step: 'work' });
    expect(pendingHandout(cwd)?.tree).toBe(workTree(cwd));
  });

  it("a deterministic part's halt takes the edited tree at the next hand-out", async () => {
    const cwd = repo();
    let red = true;
    const w = parted();
    w.steps[1].parts![2] = { name: 'm', gate: () => gateOf([{ id: 'm', status: red ? 'FAIL' : 'PASS', message: red ? 'crashed' : '' }]) };
    await runStep(w, cwd);
    expect(await runStep(w, cwd, { verify: true })).toHaveProperty('halt');
    writeFileSync(join(cwd, 'person.txt'), 'fixed by hand\n');
    red = false;
    expect(await runStep(w, cwd)).toMatchObject({ step: 'check' });
    expect(git(cwd, 'ls-tree', '-r', '--name-only', pendingHandout(cwd)?.tree as string)).toContain('person.txt');
  });
});

// Claude Code's own rule: a `.git` holding HEAD and an objects folder gets its session lock in info/exclude; then it writes the lock.
function harnessSession(project: string): void {
  const dotgit = join(project, '.git');
  if (existsSync(join(dotgit, 'HEAD')) && statSync(join(dotgit, 'objects')).isDirectory()) {
    // Claude Code's append goes on without a word where `.git` is read-only, as the box's is.
    try {
      mkdirSync(join(dotgit, 'info'), { recursive: true });
      appendFileSync(join(dotgit, 'info', 'exclude'), '# claude-code-runtime\n**/.claude/scheduled_tasks.lock\n');
    } catch { /* read-only */ }
  }
  mkdirSync(join(project, '.claude'), { recursive: true });
  writeFileSync(join(project, '.claude', 'scheduled_tasks.lock'), '{"pid":14}');
}

const committed = (cwd: string): string[] => git(cwd, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(f => !f.startsWith('.xp/'));

const doorFlow = (): Workflow => ({
  name: 'xp', brief: toyBrief('next'), sandbox: () => ({ image: 'x' }),
  steps: [
    { name: 'ready', gate: () => gateOf([]) },
    { name: 'work', agent: 'toy', context: () => 'Write door.py.', gate: c => gateOf([{ id: 'door', status: existsSync(join(c, 'door.py')) ? 'PASS' : 'FAIL', message: 'door.py missing' }]) },
    { name: 'next', agent: 'toy', context: () => 'Next.', gate: () => gateOf([]) },
  ],
});

describe('the engine commits only the project', () => {
  it('leaves out what a harness ignores for its own session, as in any repository', async () => {
    const cwd = repo();
    startSandbox(doorFlow(), cwd, tempDir('xp-plugin-'));
    await runStep(doorFlow(), cwd);
    harnessSession(workspaceDir(cwd));
    writeFileSync(join(workspaceDir(cwd), 'door.py'), 'x\n');
    expect(await runStep(doorFlow(), cwd, { verify: true })).toMatchObject({ step: 'next' });
    expect(committed(cwd)).toEqual(['door.py']);
  });

  it("honours the human's global git ignore in the workspace", async () => {
    const xdg = tempDir('xp-xdg-');
    mkdirSync(join(xdg, 'git'));
    writeFileSync(join(xdg, 'git', 'ignore'), '*.local\n');
    const saved = { x: process.env.XDG_CONFIG_HOME, g: process.env.GIT_CONFIG_GLOBAL };
    process.env.XDG_CONFIG_HOME = xdg;
    try {
      const cwd = repo();
      startSandbox(doorFlow(), cwd, tempDir('xp-plugin-'));
      await runStep(doorFlow(), cwd);
      writeFileSync(join(workspaceDir(cwd), 'door.py'), 'x\n');
      writeFileSync(join(workspaceDir(cwd), 'notes.local'), 'n\n');
      expect(await runStep(doorFlow(), cwd, { verify: true })).toMatchObject({ step: 'next' });
      expect(committed(cwd)).toEqual(['door.py']);
    } finally {
      if (saved.x === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = saved.x;
    }
  });
});

// A nested repository `sub/` with a.txt committed and an ignored out/big, added to the checkout as a gitlink.
function withSubmodule(path = 'sub'): string {
  const cwd = repo();
  const sub = join(cwd, path);
  mkdirSync(join(sub, 'out'), { recursive: true });
  git(sub, 'init', '-q');
  writeFileSync(join(sub, 'a.txt'), 'inner\n');
  writeFileSync(join(sub, '.gitignore'), 'out/\n');
  writeFileSync(join(sub, 'out', 'big'), 'big\n');
  git(sub, 'add', '-A');
  git(sub, 'commit', '-q', '-m', 'inner');
  git(cwd, 'add', path);
  git(cwd, 'commit', '-q', '-m', 'sub');
  return cwd;
}

// A box process's swap, standing in on the host: before each git `read-tree --reset` or `clean`, `target` becomes a link to `canary`; PATH set back by the returned call.
function swapBeforeGit(target: string, canary: string): () => void {
  const bin = tempDir('xp-shim-');
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" --reset "*|*" clean "*) rm -rf "${target}"; ln -s "${canary}" "${target}";; esac\nexec ${real} "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path ?? ''}`;
  return () => { process.env.PATH = path; };
}

// A folder of the human's outside the box, its files listed after.
function canaryDir(): string {
  const canary = tempDir('xp-canary-');
  writeFileSync(join(canary, 'keep.txt'), "the human's\n");
  mkdirSync(join(canary, 'docs'));
  writeFileSync(join(canary, 'docs', 'notes.md'), 'n\n');
  return canary;
}

describe('a submodule\'s folder the box swaps for a link while the host fills it', () => {
  it('writes and cleans nothing outside the workspace for an initialized submodule', () => {
    const cwd = withSubmodule();
    startSandbox(boxed(), cwd, ROOT);
    handOut(boxed(), cwd);
    const canary = canaryDir();
    const restore = swapBeforeGit(join(workspaceDir(cwd), 'sub'), canary);
    try { bringBack(boxed(), cwd); } finally { restore(); }
    expect(readdirSync(canary).sort()).toEqual(['docs', 'keep.txt']);
  });

  it('keeps a submodule turned into a plain folder when the next submodule takes its place in the list', () => {
    const cwd = withSubmodule('a');
    const b = join(cwd, 'b');
    mkdirSync(b);
    git(b, 'init', '-q');
    writeFileSync(join(b, 'b.txt'), 'b\n');
    git(b, 'add', '-A');
    git(b, 'commit', '-q', '-m', 'b');
    git(cwd, 'add', 'b');
    git(cwd, 'commit', '-q', '-m', 'b');
    startSandbox(boxed(), cwd, ROOT);
    handOut(boxed(), cwd);
    git(cwd, 'rm', '-q', '--cached', 'a');
    rmSync(join(cwd, 'a', '.git'), { recursive: true, force: true });
    git(cwd, 'add', 'a');
    git(cwd, 'commit', '-q', '-m', 'a is a folder');
    handOut(boxed(), cwd);
    expect([existsSync(join(workspaceDir(cwd), 'a', 'a.txt')), readFileSync(join(workspaceDir(cwd), 'b', 'b.txt'), 'utf-8')]).toEqual([true, 'b\n']);
  });

  it('cleans nothing outside the workspace for an uninitialized submodule', async () => {
    const cwd = withSubmodule();
    removeTree(join(cwd, 'sub'));
    mkdirSync(join(cwd, 'sub'));
    startSandbox(boxed(), cwd, ROOT);
    await runStep(boxed(), cwd);
    const canary = canaryDir();
    const restore = swapBeforeGit(join(workspaceDir(cwd), 'sub'), canary);
    try { bringBack(boxed(), cwd); } finally { restore(); }
    expect(readdirSync(canary).sort()).toEqual(['docs', 'keep.txt']);
  });

  it('writes and cleans nothing outside the workspace for a submodule whose parent folder the box swaps', () => {
    const cwd = withSubmodule('vendor/lib');
    startSandbox(boxed(), cwd, ROOT);
    handOut(boxed(), cwd);
    const canary = canaryDir();
    mkdirSync(join(canary, 'lib'));
    writeFileSync(join(canary, 'lib', 'mine.txt'), 'm\n');
    const restore = swapBeforeGit(join(workspaceDir(cwd), 'vendor'), canary);
    try { bringBack(boxed(), cwd); } finally { restore(); }
    expect([readdirSync(canary).sort(), readdirSync(join(canary, 'lib'))]).toEqual([['docs', 'keep.txt', 'lib'], ['mine.txt']]);
  });
});

describe('copies hold an initialized submodule\'s files', () => {
  it('a copy holds an initialized submodule\'s files', async () => {
    const cwd = withSubmodule();
    const seen = await exportTree(cwd, 'HEAD', dir => [existsSync(join(dir, 'sub', 'a.txt')), existsSync(join(dir, 'sub', 'a.txt')) && readFileSync(join(dir, 'sub', 'a.txt'), 'utf-8'), existsSync(join(dir, 'sub', '.git')), existsSync(join(dir, 'sub', 'out', 'big'))]);
    expect(seen).toEqual([true, 'inner\n', false, false]);
  });

  it('a submodule with a deleted file, a nested gitlink and an untracked repo still copies', async () => {
    const cwd = withSubmodule();
    const sub = join(cwd, 'sub');
    writeFileSync(join(sub, 'd.txt'), 'd\n');
    git(sub, 'add', 'd.txt');
    git(sub, 'commit', '-q', '-m', 'd');
    rmSync(join(sub, 'd.txt'));
    for (const name of ['deep', 'un']) {
      mkdirSync(join(sub, name));
      git(join(sub, name), 'init', '-q');
      writeFileSync(join(sub, name, 'x.txt'), 'x\n');
      git(join(sub, name), 'add', '-A');
      git(join(sub, name), 'commit', '-q', '-m', 'x');
    }
    git(sub, 'add', 'deep');
    const text = await exportTree(cwd, 'HEAD', dir => existsSync(join(dir, 'sub', 'a.txt')) && readFileSync(join(dir, 'sub', 'a.txt'), 'utf-8'));
    expect(text).toBe('inner\n');
  });

  it('a relative link inside a submodule stays relative', async () => {
    const cwd = withSubmodule();
    symlinkSync('a.txt', join(cwd, 'sub', 'l'));
    const seen = await exportTree(cwd, 'HEAD', dir => [existsSync(join(dir, 'sub', 'l')), existsSync(join(dir, 'sub', 'l')) && readlinkSync(join(dir, 'sub', 'l'))]);
    expect(seen).toEqual([true, 'a.txt']);
  });

  it('a directory link inside a submodule is copied', async () => {
    const cwd = withSubmodule();
    mkdirSync(join(cwd, 'sub', 'real'));
    writeFileSync(join(cwd, 'sub', 'real', 'f.txt'), 'f\n');
    symlinkSync('real', join(cwd, 'sub', 'dl'));
    const seen = await exportTree(cwd, workTree(cwd), dir => [readlinkSync(join(dir, 'sub', 'dl')), readFileSync(join(dir, 'sub', 'real', 'f.txt'), 'utf-8')]);
    expect(seen).toEqual(['real', 'f\n']);
  });

  it('a dangling link inside a submodule is copied', async () => {
    const cwd = withSubmodule();
    symlinkSync('nowhere', join(cwd, 'sub', 'dead'));
    const seen = await exportTree(cwd, workTree(cwd), dir => readlinkSync(join(dir, 'sub', 'dead')));
    expect(seen).toBe('nowhere');
  });

  it('a nested submodule is filled', async () => {
    const cwd = withSubmodule();
    const sub = join(cwd, 'sub');
    mkdirSync(join(sub, 'deep'));
    git(join(sub, 'deep'), 'init', '-q');
    writeFileSync(join(sub, 'deep', 'x.txt'), 'x\n');
    git(join(sub, 'deep'), 'add', '-A');
    git(join(sub, 'deep'), 'commit', '-q', '-m', 'x');
    git(sub, 'add', 'deep');
    git(sub, 'commit', '-q', '-m', 'deep');
    git(cwd, 'add', 'sub');
    git(cwd, 'commit', '-q', '-m', 'sub');
    const text = await exportTree(cwd, 'HEAD', dir => readFileSync(join(dir, 'sub', 'deep', 'x.txt'), 'utf-8'));
    expect(text).toBe('x\n');
  });

  it('a read-only export is removed and the callback\'s value returned', async () => {
    const cwd = repo();
    let kept = '';
    const result = await exportTree(cwd, 'HEAD', dir => {
      kept = dir;
      mkdirSync(join(dir, 'ro'));
      writeFileSync(join(dir, 'ro', 'f'), 'f\n');
      chmodSync(join(dir, 'ro', 'f'), 0o444);
      chmodSync(join(dir, 'ro'), 0o555);
      return 'green';
    });
    expect([result, existsSync(kept)]).toEqual(['green', false]);
  });

  it('an uninitialized submodule is an empty folder in the copy', async () => {
    const cwd = repo();
    git(cwd, 'update-index', '--add', '--cacheinfo', `160000,${git(cwd, 'rev-parse', 'HEAD')},sub`);
    git(cwd, 'commit', '-q', '-m', 'sub');
    const seen = await exportTree(cwd, 'HEAD', dir => [lstatSync(join(dir, 'sub')).isDirectory(), readdirSync(join(dir, 'sub'))]);
    expect(seen).toEqual([true, []]);
  });

  it('an initialized submodule that holds no file is an empty folder in the copy and the box, its attempt no edit of it', async () => {
    const cwd = withSubmodule();
    const sub = join(cwd, 'sub');
    rmSync(join(sub, 'out'), { recursive: true });
    git(sub, 'rm', '-q', '-r', '.');
    git(sub, 'commit', '-q', '-m', 'empty');
    git(cwd, 'commit', '-q', '-a', '-m', 'sub emptied');
    expect(await exportTree(cwd, 'HEAD', dir => readdirSync(join(dir, 'sub')))).toEqual([]);
    startSandbox(boxed(), cwd, ROOT);
    handOut(boxed(), cwd);
    expect(readdirSync(join(workspaceDir(cwd), 'sub'))).toEqual([]);
    expect(bringBack(boxed(), cwd)).toEqual([]);
  });

  it('an untracked nested repo is an empty folder in a copy of the work tree', async () => {
    const cwd = repo();
    mkdirSync(join(cwd, 'n'));
    git(join(cwd, 'n'), 'init', '-q');
    writeFileSync(join(cwd, 'n', 'a.txt'), 'a\n');
    git(join(cwd, 'n'), 'add', '-A');
    git(join(cwd, 'n'), 'commit', '-q', '-m', 'n');
    expect(await exportTree(cwd, workTree(cwd), dir => existsSync(join(dir, 'n', 'a.txt')))).toBe(false);
  });

  it('hands out an initialized submodule\'s files as the checkout has them: a stray file goes, ignored output stays', () => {
    const cwd = withSubmodule();
    startSandbox(boxed(), cwd, ROOT);
    handOut(boxed(), cwd);
    const ws = workspaceDir(cwd);
    expect([readFileSync(join(ws, 'sub', 'a.txt'), 'utf-8'), existsSync(join(ws, 'sub', '.git'))]).toEqual(['inner\n', false]);
    writeFileSync(join(ws, 'sub', 'stray.txt'), 's\n');
    mkdirSync(join(ws, 'sub', 'out'));
    writeFileSync(join(ws, 'sub', 'out', 'big'), 'built\n');
    writeFileSync(join(cwd, 'sub', 'a.txt'), 'moved\n');
    handOut(boxed(), cwd);
    expect([readFileSync(join(ws, 'sub', 'a.txt'), 'utf-8'), existsSync(join(ws, 'sub', 'stray.txt')), existsSync(join(ws, 'sub', 'out', 'big'))]).toEqual(['moved\n', false, true]);
  });

  it('fails the attempt for an edit inside a submodule, and hands the retry the checkout\'s submodule', async () => {
    const cwd = withSubmodule();
    startSandbox(boxed(), cwd, ROOT);
    await runStep(boxed(), cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    writeFileSync(join(ws, 'sub', 'a.txt'), 'edited\n');
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: workspace: sub\/a\.txt /);
    expect(readFileSync(join(ws, 'sub', 'a.txt'), 'utf-8')).toBe('inner\n');
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'next' });
    expect(readFileSync(join(cwd, 'sub', 'a.txt'), 'utf-8')).toBe('inner\n');
  });

  it('fails the attempt for an edit to a tracked file inside a nested submodule', async () => {
    const cwd = withSubmodule();
    const sub = join(cwd, 'sub');
    mkdirSync(join(sub, 'deep'));
    git(join(sub, 'deep'), 'init', '-q');
    writeFileSync(join(sub, 'deep', 'x.txt'), 'x\n');
    git(join(sub, 'deep'), 'add', '-A');
    git(join(sub, 'deep'), 'commit', '-q', '-m', 'x');
    git(sub, 'add', 'deep');
    git(sub, 'commit', '-q', '-m', 'deep');
    git(cwd, 'add', 'sub');
    git(cwd, 'commit', '-q', '-m', 'sub');
    startSandbox(boxed(), cwd, ROOT);
    await runStep(boxed(), cwd);
    const ws = workspaceDir(cwd);
    expect(readFileSync(join(ws, 'sub', 'deep', 'x.txt'), 'utf-8')).toBe('x\n');
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    writeFileSync(join(ws, 'sub', 'deep', 'x.txt'), 'edited\n');
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(rows(cwd).at(-1)).toMatch(/ work FAIL: workspace: sub\/deep\/x\.txt /);
  });

  it('mirrors an initialized submodule\'s files for a box its agents work outside of', () => {
    const cwd = withSubmodule();
    const w: Workflow = { name: 'xp', brief: toyBrief('work'), sandbox: () => ({ image: 'x', outside: true }), steps: [] };
    handOut(w, cwd);
    expect(putBack(w, cwd)).toMatchObject({ back: [] });
    expect(readFileSync(join(workspaceDir(cwd), 'sub', 'a.txt'), 'utf-8')).toBe('inner\n');
  });

  it('an agent\'s workspace holds an initialized submodule\'s files', () => {
    const cwd = withSubmodule();
    startSandbox(boxed(), cwd, ROOT);
    handOut(boxed(), cwd);
    expect(readdirSync(join(workspaceDir(cwd), 'sub')).sort()).toEqual(['.gitignore', 'a.txt']);
  });

  it('untracked output inside a submodule does not fail the attempt: the bring-back removes it, the checkout untouched', async () => {
    const cwd = withSubmodule();
    startSandbox(boxed(), cwd, ROOT);
    await runStep(boxed(), cwd);
    const ws = join(workspaceDir(cwd), 'sub');
    writeFileSync(join(ws, 'new.txt'), 'new\n');
    expect(bringBack(boxed(), cwd)).toEqual([]);
    expect(existsSync(join(ws, 'new.txt'))).toBe(false);
    expect(git(cwd, 'status', '--porcelain')).toBe('');
  });

  it('fails the attempt for a tracked file inside a submodule deleted or turned into a link, and sets it back', async () => {
    for (const swap of [(f: string) => rmSync(f), (f: string) => { rmSync(f); symlinkSync('.gitignore', f); }]) {
      const cwd = withSubmodule();
      startSandbox(boxed(), cwd, ROOT);
      await runStep(boxed(), cwd);
      swap(join(workspaceDir(cwd), 'sub', 'a.txt'));
      expect(bringBack(boxed(), cwd)).toEqual([expect.objectContaining({ id: 'workspace', status: 'FAIL', message: expect.stringMatching(/^sub\/a\.txt is an edit inside a submodule/) })]);
      expect(readFileSync(join(workspaceDir(cwd), 'sub', 'a.txt'), 'utf-8')).toBe('inner\n');
      expect(git(cwd, 'status', '--porcelain')).toBe('');
    }
  });

  it('a submodule folder the agent removed or replaced by a file fails the attempt, is set back, its removal never staged', async () => {
    for (const swap of [(d: string) => rmSync(d, { recursive: true }), (d: string) => { rmSync(d, { recursive: true }); writeFileSync(d, 'file\n'); }]) {
      const cwd = withSubmodule();
      startSandbox(boxed(), cwd, ROOT);
      await runStep(boxed(), cwd);
      swap(join(workspaceDir(cwd), 'sub'));
      expect(bringBack(boxed(), cwd)).toEqual([expect.objectContaining({ id: 'workspace', status: 'FAIL', message: expect.stringMatching(/^sub is an edit inside a submodule/) })]);
      expect(readFileSync(join(workspaceDir(cwd), 'sub', 'a.txt'), 'utf-8')).toBe('inner\n');
      expect(git(cwd, 'status', '--porcelain')).toBe('');
    }
  });

  it('files an agent writes into an uninitialized submodule\'s folder never reach a gate', async () => {
    const cwd = withSubmodule();
    removeTree(join(cwd, 'sub'));
    mkdirSync(join(cwd, 'sub'));
    startSandbox(boxed(), cwd, ROOT);
    await runStep(boxed(), cwd);
    writeFileSync(join(workspaceDir(cwd), 'sub', 'x.txt'), 'agent\n');
    expect(bringBack(boxed(), cwd)).toEqual([]);
    expect(readdirSync(join(workspaceDir(cwd), 'sub'))).toEqual([]);
  });

  it('a submodule named like a glob excludes only itself from the bring-back', async () => {
    const cwd = withSubmodule();
    git(cwd, 'mv', 'sub', 'lib*');
    git(cwd, 'commit', '-q', '-m', 'glob');
    startSandbox(boxed(), cwd, ROOT);
    await runStep(boxed(), cwd);
    writeFileSync(join(workspaceDir(cwd), 'libfoo.c'), 'agent\n');
    expect(bringBack(boxed(), cwd)).toEqual([]);
    expect(readFileSync(join(cwd, 'libfoo.c'), 'utf-8')).toBe('agent\n');
  });

  it('a link in place of a submodule\'s parent folder is never followed by the host', async () => {
    for (const ready of [true, false]) {
      const cwd = withSubmodule();
      mkdirSync(join(cwd, 'd'));
      git(cwd, 'mv', 'sub', 'd/sub');
      git(cwd, 'commit', '-q', '-m', 'd');
      if (!ready) { removeTree(join(cwd, 'd', 'sub')); mkdirSync(join(cwd, 'd', 'sub')); }
      startSandbox(boxed(), cwd, ROOT);
      await runStep(boxed(), cwd);
      const outside = tempDir('xp-outside-');
      mkdirSync(join(outside, 'sub'));
      writeFileSync(join(outside, 'sub', 'mine.txt'), 'mine\n');
      removeTree(join(workspaceDir(cwd), 'd'));
      symlinkSync(outside, join(workspaceDir(cwd), 'd'));
      bringBack(boxed(), cwd);
      expect(readdirSync(join(outside, 'sub'))).toEqual(['mine.txt']);
    }
  });

  it('a submodule\'s parent folder the agent replaced by a file or an inner link fails the attempt, the checkout\'s folder kept', async () => {
    // A link fails earlier, on git's own refusal to stage through it.
    for (const [swap, why] of [[(d: string) => writeFileSync(d, 'file\n'), /^d\/sub is an edit inside a submodule/], [(d: string) => symlinkSync('e', d), /d\/sub' is beyond a symbolic link/]] as const) {
      const cwd = withSubmodule();
      mkdirSync(join(cwd, 'd'));
      mkdirSync(join(cwd, 'e'));
      writeFileSync(join(cwd, 'd', 'other.txt'), 'other\n');
      writeFileSync(join(cwd, 'e', 'keep.txt'), 'keep\n');
      git(cwd, 'mv', 'sub', 'd/sub');
      git(cwd, 'add', '-A');
      git(cwd, 'commit', '-q', '-m', 'd');
      startSandbox(boxed(), cwd, ROOT);
      await runStep(boxed(), cwd);
      removeTree(join(workspaceDir(cwd), 'd'));
      swap(join(workspaceDir(cwd), 'd'));
      expect(bringBack(boxed(), cwd)).toEqual([expect.objectContaining({ id: 'workspace', status: 'FAIL', message: expect.stringMatching(why) })]);
      expect(readFileSync(join(cwd, 'd', 'other.txt'), 'utf-8')).toBe('other\n');
      expect(readFileSync(join(cwd, 'd', 'sub', 'a.txt'), 'utf-8')).toBe('inner\n');
      expect(git(cwd, 'status', '--porcelain')).toBe('');
    }
  });

  it('a second hand-out writes no unchanged submodule file again', () => {
    const cwd = withSubmodule();
    startSandbox(boxed(), cwd, ROOT);
    handOut(boxed(), cwd);
    const file = join(workspaceDir(cwd), 'sub', 'a.txt'), was = statSync(file, { bigint: true }).mtimeNs;
    handOut(boxed(), cwd);
    expect(statSync(file, { bigint: true }).mtimeNs).toBe(was);
  });
});

// What an agent in the box can do with the stock image's git: a repository at `dir` whose fsmonitor touches a marker file, run by any git that looks inside it.
function plantRepo(dir: string, head?: string): string {
  const marker = join(tempDir('xp-marker-'), 'ran');
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  if (head) writeFileSync(join(dir, '.git', 'HEAD'), `${head}\n`);
  else {
    writeFileSync(join(dir, 'f'), 'x\n');
    execFileSync('git', ['add', 'f'], { cwd: dir });
    execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@a', 'commit', '-q', '-m', 'n'], { cwd: dir });
  }
  execFileSync('git', ['config', 'core.fsmonitor', `touch ${marker}; false`], { cwd: dir });
  return marker;
}

describe('a repository the agent makes in the workspace runs nothing on the host', () => {
  it('runs no fsmonitor of a repository the agent made, at the verify that judges it', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    const marker = plantRepo(join(ws, 'sub'));
    await runStep(boxed(), cwd, { verify: true });
    expect(existsSync(marker)).toBe(false);
  });

  it('runs no fsmonitor of a repository the agent put in a submodule\'s folder, through every sync of the workspace', () => {
    const cwd = withSubmodule();
    appendRow(cwd, 'ready', 'PASS');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'row');
    startSandbox(boxed(), cwd, ROOT);
    handOut(boxed(), cwd);
    const marker = plantRepo(join(workspaceDir(cwd), 'sub'), git(cwd, 'rev-parse', 'HEAD:sub'));
    expect(bringBack(boxed(), cwd)).toEqual([]);
    dropUntaken(boxed(), cwd, []);
    handOut(boxed(), cwd, true, true);
    expect(bringBack(boxed(), cwd)).toEqual([]);
    handOut(boxed(), cwd);
    expect(existsSync(marker)).toBe(false);
  });

  it('runs no fsmonitor of a repository the agent put in a submodule\'s folder under a human\'s submodule.recurse, when the submodule moves', () => {
    const config = join(tempDir('xp-gitconfig-'), 'config');
    writeFileSync(config, '[submodule]\n\trecurse = true\n');
    const saved = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = config;
    try {
      // A submodule as `git submodule add` makes it: in .gitmodules, active in the checkout's config.
      const inner = repo();
      writeFileSync(join(inner, 'a.txt'), 'inner\n');
      git(inner, 'add', '-A');
      git(inner, 'commit', '-q', '-m', 'inner');
      const cwd = repo();
      git(cwd, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'sub');
      git(cwd, 'commit', '-q', '-m', 'sub');
      startSandbox(boxed(), cwd, ROOT);
      handOut(boxed(), cwd);
      const marker = plantRepo(join(workspaceDir(cwd), 'sub'));
      writeFileSync(join(cwd, 'sub', 'b.txt'), 'b\n');
      git(join(cwd, 'sub'), 'add', '-A');
      git(join(cwd, 'sub'), '-c', 'user.name=a', '-c', 'user.email=a@a', 'commit', '-q', '-m', 'moved');
      git(cwd, 'add', 'sub');
      git(cwd, 'commit', '-q', '-m', 'sub moved');
      handOut(boxed(), cwd);
      expect(existsSync(marker)).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = saved;
    }
  });
});

describe('the Stop payload of a boxed step: compared, never opened on the host', () => {
  // The verb as the relay runs it: in the checkout, the payload on stdin.
  async function relayed(cwd: string, transcript: string): Promise<number> {
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([JSON.stringify({ agent_transcript_path: transcript })]) as unknown as typeof process.stdin);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const saved = process.cwd();
    process.chdir(cwd);
    try { return await main(boxed(), ['stop-gate', '--no-wait'], {}); } finally { process.chdir(saved); vi.restoreAllMocks(); }
  }
  const dispatch = (prompt: string): string => [{ type: 'user', message: { content: `Read ${prompt} with the Read tool and follow it exactly as your task.` } },
    { type: 'assistant', timestamp: '2026-11-30T10:00:00.000Z', message: { id: 'm', model: 'claude-sonnet-5', usage: { input_tokens: 7 } } }].map(l => JSON.stringify(l)).join('\n') + '\n';
  // The step's transcript where Claude Code keeps it in the box's home.
  function inBox(cwd: string, text: string): string {
    const rel = join('.claude', 'projects', 'p', 's1', 'subagents', 'agent-1.jsonl');
    mkdirSync(join(boxHome(cwd), rel, '..'), { recursive: true });
    writeFileSync(join(boxHome(cwd), rel), text);
    return join(homeDir(cwd), rel);
  }

  it('gates its own dispatch, named by a transcript in the box\'s home', async () => {
    const cwd = withFiles();
    const r = await runStep(boxed(), cwd) as { promptFile: string };
    expect(await relayed(cwd, inBox(cwd, dispatch(r.promptFile)))).toBe(2);
  });

  it('never reads a transcript outside the box: a host file naming the dispatch passes ungated', async () => {
    const cwd = withFiles();
    const r = await runStep(boxed(), cwd) as { promptFile: string };
    const host = join(tempDir('xp-host-'), 'agent.jsonl');
    writeFileSync(host, dispatch(r.promptFile));
    expect(await relayed(cwd, host)).toBe(0);
  });

  it('answers at once for a transcript that is a FIFO in the box', async () => {
    const cwd = withFiles();
    const r = await runStep(boxed(), cwd) as { promptFile: string };
    const fifo = inBox(cwd, '').replace(homeDir(cwd), boxHome(cwd));
    rmSync(fifo);
    execFileSync('mkfifo', [fifo]);
    // A writer that fills it after 3 s: a host that opens it waits for it.
    const writer = spawn(process.execPath, ['-e', `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(fifo)}, ${JSON.stringify(dispatch(r.promptFile))}), 3000)`], { stdio: 'ignore' });
    try {
      const t0 = Date.now();
      const code = await relayed(cwd, fifo.replace(boxHome(cwd), homeDir(cwd)));
      expect(Date.now() - t0).toBeLessThan(1500);
      expect(code).toBe(0);
    } finally { try { process.kill(writer.pid as number); } catch { /* gone */ } }
  });

  it('writes a landing verify\'s usage row before the land cleans the home', async () => {
    const cwd = withFiles();
    const r = await runStep(boxed(), cwd) as { promptFile: string };
    expect(await relayed(cwd, inBox(cwd, dispatch(r.promptFile)))).toBe(2);
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    expect(await runStep(boxed(), cwd, { verify: true })).toMatchObject({ step: 'next' });
    expect(readUsageRows(cwd).map(u => [u.step, u.status, u.input])).toEqual([['work', 'PASS', 7]]);
  });
});

describe('a noted transcript of a boxed checkout whose box is down', () => {
  it('is never read on the host: no usage row from a host file at the box\'s path', async () => {
    const cwd = withFiles();
    const r = await runStep(boxed(), cwd) as { promptFile: string };
    const at = join(homeDir(cwd), '.claude', 'projects', 'p', 's1', 'subagents', 'agent-1.jsonl');
    writeFileSync(join(scratchDir(cwd), 'transcript-work.txt'), at);
    stopSandbox(cwd);
    mkdirSync(join(at, '..'), { recursive: true });
    writeFileSync(at, JSON.stringify({ type: 'assistant', timestamp: '2026-11-30T10:00:00.000Z', message: { id: 'm', model: 'claude-sonnet-5', usage: { input_tokens: 7 } } }) + '\n');
    recordUsage(boxed(), cwd, join(cwd, 'brief', '01-x.md'), { label: 'work', pass: true });
    expect(readUsageRows(cwd)).toEqual([]);
    expect(r.promptFile).toBeTruthy();
  });
});

describe('a try is the tree the agent left: the workspace\'s under a sandbox, also when the bring-back fails', () => {
  const tagOf = (row: string): string | undefined => row.match(/\(tree (\w+)\)$/)?.[1];
  const outside = (cwd: string): string => { const ws = workspaceDir(cwd); symlinkSync('/etc/passwd', join(ws, 'outside')); return ws; };
  const drive = async (cwd: string, ws: string, write: boolean): Promise<object> => {
    let r: object = {};
    for (let i = 0; i < 30 && !('halt' in r); i++) {
      if (write) writeFileSync(join(ws, `try-${i}.txt`), 'x\n');
      r = await runStep(boxed(), cwd, { verify: true });
    }
    return r;
  };

  it('tags each verify with the workspace\'s tree: an agent that changes it every try against a refused bring-back halts after six rows, each its own tag', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const r = await drive(cwd, outside(cwd), true);
    const fails = rows(cwd).filter(x => x.includes(' work FAIL'));
    expect(fails.every(f => f.includes('workspace: outside links outside the project'))).toBe(true);
    expect(fails).toHaveLength(6);
    expect(new Set(fails.map(tagOf)).size).toBe(6);
    expect(r).toMatchObject({ halt: expect.stringMatching(/^work spent its tries and has no fallback/) });
  });

  it('keeps three rows a try for an agent that changes nothing: one tag, the sixth try at row sixteen (CONTRACT "three on one tree count one")', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const r = await drive(cwd, outside(cwd), false);
    const fails = rows(cwd).filter(x => x.includes(' work FAIL'));
    expect(fails).toHaveLength(16);
    expect(new Set(fails.map(tagOf)).size).toBe(1);
    expect(r).toMatchObject({ halt: expect.stringMatching(/^work spent its tries/) });
    // Sixteen FAIL rows for six tries; the halt names no count a reader of the history could not find there.
    expect((r as { halt: string }).halt).not.toMatch(/\d+ times/);
  });

  it('ends the Stop hook\'s tier after three stops that each changed the workspace, the bring-back refused every time', async () => {
    const cwd = withFiles();
    const handed = await runStep(boxed(), cwd) as { promptFile: string };
    const ws = outside(cwd);
    const input = JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.promptFile) });
    const codes: number[] = [];
    for (let i = 0; i < 12 && codes.at(-1) !== 0; i++) {
      writeFileSync(join(ws, `stop-${i}.txt`), 'x\n');
      codes.push((await stopGate(boxed(), input)).code);
    }
    expect(codes).toEqual([2, 2, 0]);
  });

  it('never counts a gate\'s own writes as a try: the workspace is set back after each run, the tier test and the row read the same tree, and an agent that changes nothing ends its tier in two stops', async () => {
    const cwd = withFiles();
    let n = 0;
    const w = boxed();
    w.steps[1].gate = () => { writeFileSync(join(workspaceDir(cwd), `gate-${n++}.txt`), 'x\n'); return gateOf([{ id: 'out', status: 'FAIL', message: 'no' }]); };
    const handed = await runStep(w, cwd) as { promptFile: string };
    const input = JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.promptFile) });
    const codes: number[] = [];
    for (let i = 0; i < 12 && codes.at(-1) !== 0; i++) codes.push((await stopGate(w, input)).code);
    expect(codes).toEqual([2, 0]);
    expect(readdirSync(workspaceDir(cwd)).filter(f => f.startsWith('gate-'))).toEqual([]);
  });

  it('gives one workspace state one id, whether the Stop hook or the verify wrote the row', async () => {
    const cwd = withFiles();
    const handed = await runStep(boxed(), cwd) as { promptFile: string };
    const ws = outside(cwd);
    writeFileSync(join(ws, 'work.txt'), 'x\n');
    expect((await stopGate(boxed(), JSON.stringify({ agent_transcript_path: dispatchTranscript(handed.promptFile) }))).code).toBe(2);
    await runStep(boxed(), cwd, { verify: true });
    const tags = rows(cwd).filter(x => x.includes(' work FAIL')).map(tagOf);
    expect(tags).toHaveLength(2);
    expect(tags[0]).toBe(tags[1]);
    expect(tags[0]).not.toBe(workTree(cwd));
  });
});

describe('a box its agents work outside of: its workspace mirrors the checkout before a gate', () => {
  const mirror: Workflow = { name: 'xp', brief: toyBrief('work'), sandbox: () => ({ image: 'x', outside: true }), steps: [] };
  const mirrored = (): { cwd: string; ws: string } => {
    const cwd = repo();
    writeFileSync(join(cwd, 'keep.txt'), 'one\n');
    writeFileSync(join(cwd, '.gitignore'), 'deps/\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'files');
    handOut(mirror, cwd);
    putBack(mirror, cwd);
    return { cwd, ws: workspaceDir(cwd) };
  };

  it('sets the workspace to the checkout before a gate: a sibling gate\'s rewrite, removal and output go, ignored files stay', () => {
    const { cwd, ws } = mirrored();
    writeFileSync(join(ws, 'a-out.txt'), 'a\n');
    writeFileSync(join(ws, 'keep.txt'), 'formatted by a\n');
    rmSync(join(ws, '.gitignore'));
    mkdirSync(join(ws, 'deps'));
    writeFileSync(join(ws, 'deps', 'cache.js'), '');
    writeFileSync(join(cwd, 'b.txt'), 'b\n');
    putBack(mirror, cwd);
    expect(existsSync(join(ws, 'a-out.txt'))).toBe(false);
    expect(readFileSync(join(ws, 'keep.txt'), 'utf-8')).toBe('one\n');
    expect(readFileSync(join(ws, '.gitignore'), 'utf-8')).toBe('deps/\n');
    expect(readFileSync(join(ws, 'b.txt'), 'utf-8')).toBe('b\n');
    expect(existsSync(join(ws, 'deps', 'cache.js'))).toBe(true);
  });

  it('follows the checkout: an edit, a removal and an ignored install that stays out', () => {
    const { cwd, ws } = mirrored();
    writeFileSync(join(cwd, 'keep.txt'), 'two\n');
    rmSync(join(cwd, '.gitignore'));
    writeFileSync(join(cwd, '.gitignore'), 'deps/\n');
    mkdirSync(join(cwd, 'deps'));
    writeFileSync(join(cwd, 'deps', 'lib.js'), '');
    rmSync(join(cwd, 'brief', '01-x.md'));
    putBack(mirror, cwd);
    expect(readFileSync(join(ws, 'keep.txt'), 'utf-8')).toBe('two\n');
    expect(existsSync(join(ws, 'brief', '01-x.md'))).toBe(false);
    expect(existsSync(join(ws, 'deps'))).toBe(false);
  });

  it('mirrors a file HEAD tracks under an ignore, as a bring-back from HEAD does', () => {
    const cwd = repo();
    writeFileSync(join(cwd, '.gitignore'), 'dist/\n');
    mkdirSync(join(cwd, 'dist'));
    writeFileSync(join(cwd, 'dist', 'cli.js'), 'built\n');
    git(cwd, 'add', '-A');
    git(cwd, 'add', '-f', 'dist/cli.js');
    git(cwd, 'commit', '-q', '-m', 'dist');
    handOut(mirror, cwd);
    expect(putBack(mirror, cwd)).toMatchObject({ back: [] });
    expect(readFileSync(join(workspaceDir(cwd), 'dist', 'cli.js'), 'utf-8')).toBe('built\n');
  });

  // A real attempt fails on a link out of the project at its bring-back; the demo's does too.
  it('fails a link out of the project as a real bring-back does', () => {
    const { cwd } = mirrored();
    symlinkSync('/etc/passwd', join(cwd, 'outside'));
    expect(putBack(mirror, cwd).broken).toEqual([expect.objectContaining({ id: 'workspace', status: 'FAIL', message: expect.stringContaining('outside links outside the project') })]);
  });
});

describe('layTree', () => {
  it('lays nothing for a path the commit lacks, and throws any other git failure', () => {
    const cwd = repo();
    const dir = tempDir('lay-');
    expect(layTree(cwd, 'HEAD', dir, ['missing'])).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
    expect(() => layTree(cwd, 'no-such-rev', dir, ['.'])).toThrow(/no-such-rev/);
  });
});

// A link target climbing n folders, built: a written climb reads as a path out of the engine folder.
const up = (n: number): string => Array(n).fill('..').join('/');

describe('host git reads every name whole: -z lists, never trimmed, quoted or cut at a tab', () => {
  it('lays a commit\'s file whose name starts with a space', () => {
    const cwd = repo();
    writeFileSync(join(cwd, ' lead.txt'), 'x\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'lead');
    const dir = tempDir('lay-');
    expect(layTree(cwd, 'HEAD', dir, ['.'])).toContain(' lead.txt');
    expect(readFileSync(join(dir, ' lead.txt'), 'utf-8')).toBe('x\n');
  });

  it('brings back the first attempt of a project with nothing under .xp/', () => {
    const cwd = repo();
    writeFileSync(join(cwd, 'keep.txt'), 'one\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'f');
    startSandbox(boxed(), cwd, ROOT);
    handOut(boxed(), cwd);
    writeFileSync(join(workspaceDir(cwd), 'out.txt'), 'x\n');
    expect(bringBack(boxed(), cwd)).toEqual([]);
    expect(existsSync(join(cwd, 'out.txt'))).toBe(true);
  });

  it('fails a link that climbs out through a link whose name holds a tab', async () => {
    const cwd = withFiles();
    await runStep(boxed(), cwd);
    const ws = workspaceDir(cwd);
    mkdirSync(join(ws, 'a', 'b', 'c'), { recursive: true });
    symlinkSync(up(2), join(ws, 'a', 'b', 'c', 'up\tx'));
    symlinkSync(`a/b/c/up\tx/${up(3)}`, join(ws, 'esc'));
    expect(bringBack(boxed(), cwd)).toEqual([expect.objectContaining({ id: 'workspace', message: expect.stringContaining('esc links outside the project') })]);
  });

  it('names a file a box command changed, and puts back a pinned file, whatever its name\'s bytes', async () => {
    const cwd = withFiles();
    mkdirSync(join(cwd, '.xp-engine'));
    writeFileSync(join(cwd, '.xp-engine', 'café[1].txt'), 'v\n');
    writeFileSync(join(cwd, '.xp-engine', 'café1.txt'), 'w\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'pinned');
    await runStep(boxed(), cwd);
    writeFileSync(join(cwd, '.xp-engine', 'café[1].txt'), 'changed\n');
    writeFileSync(join(cwd, '.xp-engine', 'café1.txt'), 'mine\n');
    writeFileSync(join(cwd, '.xp-engine', 'né.txt'), 'new\n');
    const put = putBack(boxed(), cwd);
    expect(put.back).toEqual(['.xp-engine/café1.txt', '.xp-engine/café[1].txt']);
    expect(put.added).toEqual(['.xp-engine/né.txt']);
    expect(readFileSync(join(cwd, '.xp-engine', 'café[1].txt'), 'utf-8')).toBe('v\n');
  });
});

describe('the bring-back lands what it judged, or fails the attempt naming what it cannot land', () => {
  const back = async (setup: (ws: string) => void, cwd = withFiles()): Promise<ReturnType<typeof bringBack>> => {
    await runStep(boxed(), cwd);
    const ws = workspaceDir(cwd);
    writeFileSync(join(ws, 'out.txt'), 'x\n');
    setup(ws);
    return bringBack(boxed(), cwd);
  };

  it('fails a file the attempt\'s own ignore line hides: the box would judge it, the commit lack it', async () => {
    expect(await back(ws => {
      writeFileSync(join(ws, 'impl.py'), 'X = 1\n');
      appendFileSync(join(ws, '.gitignore'), 'impl.py\n');
    })).toEqual([expect.objectContaining({ id: 'workspace', message: expect.stringContaining('impl.py is hidden by an ignore line this attempt wrote') })]);
  });

  it('keeps ignored output the handed tree ignores, under an attempt that changed the ignore file', async () => {
    expect(await back(ws => {
      mkdirSync(join(ws, 'deps'), { recursive: true });
      writeFileSync(join(ws, 'deps', 'more.js'), '');
      appendFileSync(join(ws, '.gitignore'), '*.log\n');
    })).toEqual([]);
  });

  // A folder of output the handed tree ignores file by file (`*.pyc`, `*.log`): git lists it as the folder, which no such line matches.
  for (const [what, dir, file, line] of [['a cache folder', 'pkg/__pycache__', 'a.pyc', 'x.txt'], ['a folder the attempt ignores', 'gen', 'run.log', 'src/gen/']]) {
    it(`keeps ${what} of output the handed tree ignores file by file, under an attempt that changed the ignore file`, async () => {
      const cwd = repo();
      mkdirSync(join(cwd, 'src'));
      writeFileSync(join(cwd, 'src', '.gitignore'), '*.pyc\n*.log\n');
      expect(await back(ws => {
        mkdirSync(join(ws, 'src', dir), { recursive: true });
        writeFileSync(join(ws, 'src', dir, file), '');
        appendFileSync(join(ws, '.gitignore'), `${line}\n`);
      }, withFilesAt(cwd))).toEqual([]);
    });
  }

  it('fails a repository the agent made in the workspace, which no commit can hold', async () => {
    expect(await back(ws => { plantRepo(join(ws, 'sub')); })).toEqual([expect.objectContaining({ id: 'workspace', message: expect.stringContaining('sub is a repository inside the workspace') })]);
  });

  it('lands next to a link the project already commits that leaves it', async () => {
    const cwd = repo();
    mkdirSync(join(cwd, 'fixtures'));
    symlinkSync('/etc/hostname', join(cwd, 'fixtures', 'abs'));
    symlinkSync(`${up(2)}/outside`, join(cwd, 'fixtures', 'out'));
    expect(await back(() => {}, withFilesAt(cwd))).toEqual([]);
  });

  it('fails a committed link the attempt sends out of the project through a link of its own', async () => {
    const cwd = repo();
    mkdirSync(join(cwd, 'deep', 'b'), { recursive: true });
    writeFileSync(join(cwd, 'deep', 'b', 'f'), '');
    symlinkSync(`b/${up(2)}`, join(cwd, 'deep', 'a'));
    expect(await back(ws => {
      rmSync(join(ws, 'deep', 'b'), { recursive: true });
      mkdirSync(join(ws, 'c'));
      symlinkSync('../c', join(ws, 'deep', 'b'));
    }, withFilesAt(cwd))).toEqual([expect.objectContaining({ id: 'workspace', message: expect.stringContaining('deep/a links outside the project') })]);
  });

  it('fails a link into .git or .xp/: the host would read the checkout\'s own there', async () => {
    expect(await back(ws => { symlinkSync('.git/config', join(ws, 'leak')); })).toEqual([expect.objectContaining({ id: 'workspace', message: expect.stringContaining('leak links into .git') })]);
    expect(await back(ws => { mkdirSync(join(ws, 'd')); symlinkSync('../.xp', join(ws, 'd', 'log')); })).toEqual([expect.objectContaining({ id: 'workspace', message: expect.stringContaining('d/log links into .xp') })]);
  });

  it('hands out a retry and brings back after an edit to the workspace\'s .xp/', async () => {
    const cwd = repo();
    mkdirSync(join(cwd, '.xp'));
    writeFileSync(join(cwd, '.xp', 'usage.tsv'), 'row\n');
    const ws = workspaceDir(withFilesAt(cwd));
    await runStep(boxed(), cwd);
    appendFileSync(join(ws, '.xp', 'usage.tsv'), 'agent\n');
    appendFileSync(join(cwd, '.xp', 'usage.tsv'), 'engine\n');
    expect(() => handOut(boxed(), cwd, true)).not.toThrow();
    appendFileSync(join(ws, '.xp', 'usage.tsv'), 'agent\n');
    expect(bringBack(boxed(), cwd)).toEqual([]);
    expect(readFileSync(join(cwd, '.xp', 'usage.tsv'), 'utf-8')).toBe('row\nengine\n');
  });
});
