// A folder's commands under the sandbox: run in the box, on the work as the agent left it, what they write landed; on a stub runtime, then on a real box (podman only).
import { afterEach, beforeAll, beforeEach, describe, it, expect } from 'vitest';
import { execSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { folder, project, subjects } from './helpers/folder.js';
import { git } from './helpers/repo.js';
import { fakeRuntime } from './helpers/runtime.js';
import { tempDir } from './helpers/temp-dir.js';
import { until } from './helpers/ready.js';
import { endRun, pidOf, spawnDetached } from '../src/background.js';
import { ROOT } from '../src/cli.js';
import { folderWorkflow } from '../src/folder.js';
import { rows } from '../src/history.js';
import { ensureImage, run, SANDBOX_DOWN, startSandbox, stopSandbox } from '../src/sandbox.js';
import { promptDir } from '../src/scratch.js';
import { drive, runStep } from '../src/step.js';
import { workspaceDir } from '../src/workspace.js';
import type { Sandbox, Workflow } from '../src/workflow.js';

const env = { home: process.env.HOME, ci: process.env.CI, path: process.env.PATH };
// The default is under test: a CI machine's `CI=true` turns the sandbox off.
beforeEach(() => { process.env.HOME = tempDir('xp-home-'); delete process.env.CI; });
afterEach(() => {
  for (const [k, v] of [['HOME', env.home], ['CI', env.ci], ['PATH', env.path]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});

// The folder as a workflow on the project, its box started.
function started(dir: string, cwd: string, stock: Sandbox): Workflow {
  const w = folderWorkflow(dir, { agent: 'a', stock, checkout: cwd });
  startSandbox(w, cwd, ROOT);
  return w;
}
// A file the agent writes where it works.
const write = (cwd: string, name: string, text: string): void => writeFileSync(join(workspaceDir(cwd), name), text);

describe('a folder\'s commands with the sandbox on', () => {
  beforeEach(() => { fakeRuntime(); });
  const STOCK = { image: 'x' };

  it('run in the workspace, never in the checkout, gates/ from a copy the box reads only: doctor, skip, context, gate and fallback', async () => {
    const cwd = project();
    const log = join(tempDir('xp-log-'), 'log');
    const spec = { name: 'hi', briefs: 'briefs', doctor: `note doctor ${log}`, steps: [
      { name: 'draft', prompt: 'p.md', skip: `note skip ${log}; false`, context: `note context ${log}; echo "facts: $BRIEF_NAME"`, gate: `note gate ${log}; test -s out.txt`, fallback: `note fallback ${log}; echo x > out.txt` },
      { name: 'last', gate: 'mkdir -p done && mv briefs/01-hi.md out.txt done/' },
    ] };
    const dir = folder(spec, { 'p.md': 'Write.\n', 'gates/note': '#!/bin/sh\necho "$1 $(pwd -P) $(dirname "$0")" >> "$2"\n' });
    const w = started(dir, cwd, STOCK);
    const prompts: string[] = [];
    expect(await drive(w, cwd, (_l, p) => { prompts.push(readFileSync(p, 'utf-8')); })).toEqual({ done: true });
    expect(prompts[0]).toContain('facts: 01-hi\n');
    const lines = readFileSync(log, 'utf-8').trim().split('\n').map(l => l.split(' '));
    expect([...new Set(lines.map(l => l[0]))].sort()).toEqual(['context', 'doctor', 'fallback', 'gate', 'skip']);
    expect([...new Set(lines.map(l => l[1]))]).toEqual([realpathSync(workspaceDir(cwd))]);
    for (const l of lines) expect(l[2].startsWith(`${join(promptDir(cwd), 'folders')}/`)).toBe(true);
    // What the fallback and the last gate wrote is in the engine's commits.
    expect(git(cwd, 'show', '--format=', '--name-only', 'HEAD~1')).toContain('out.txt');
    expect(git(cwd, 'show', 'HEAD:done/out.txt')).toBe('x');
    expect(existsSync(join(cwd, 'briefs', '01-hi.md'))).toBe(false);
  });

  it('lands what an agent step\'s gate writes over the work, as with the sandbox off: no FAIL for it', async () => {
    const cwd = project();
    const w = started(folder({ name: 'hi', briefs: 'briefs', steps: [{ name: 'draft', prompt: 'p.md', gate: 'test -s out.txt && echo checked >> out.txt && echo ok > check.txt' }] }, { 'p.md': 'x' }), cwd, STOCK);
    await runStep(w, cwd);
    write(cwd, 'out.txt', 'work\n');
    await runStep(w, cwd, { verify: true });
    expect(subjects(cwd).split('\n')[0]).toBe('hi [01-hi]: draft');
    expect(git(cwd, 'show', 'HEAD:out.txt')).toBe('work\nchecked');
    expect(git(cwd, 'show', 'HEAD:check.txt')).toBe('ok');
  });

  it('read git as on the host: on a retry all of the agent\'s work is a change, an earlier step\'s commit is there', async () => {
    const cwd = project();
    const gate = 'out=$(git status --porcelain); added=$(git log -1 --diff-filter=A --format= --name-only --grep=": make$"); echo "[$added] [$out]"; test -s b.txt';
    const w = started(folder({ name: 'hi', briefs: 'briefs', steps: [{ name: 'make', gate: 'echo m > made.txt' }, { name: 'draft', prompt: 'p.md', gate }] }, { 'p.md': 'x' }), cwd, STOCK);
    await runStep(w, cwd);
    write(cwd, 'a.txt', 'a\n');
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'draft', attempt: 1 });
    write(cwd, 'c.txt', 'c\n');
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'draft', attempt: 2 });
    const said = rows(cwd).filter(r => r.includes('draft FAIL')).map(r => r.replace(/ \| /g, ' ').replace(/^.*FAIL: draft: /, '').replace(/ \(checks.*$/, ''));
    expect(said[0]).toMatch(/^\[(\.xp\/\.gate-history )?made\.txt\] \[\?\? a\.txt\]$/);
    expect(said[1]).toMatch(/\[\?\? a\.txt \?\? c\.txt\]$/);
  });

  it('fail when the checkout cannot take what they wrote', async () => {
    const cwd = project();
    const w = started(folder({ name: 'hi', briefs: 'briefs', steps: [{ name: 'make', gate: 'ln -s /etc/hostname out' }] }), cwd, STOCK);
    expect(await runStep(w, cwd)).toEqual({ halt: expect.stringContaining('make FAIL: make: out links outside the project') });
    expect(existsSync(join(cwd, 'out'))).toBe(false);
  });

  it('keep the gates of a folder outside the checkout executable where git ignores file modes (core.fileMode=false)', async () => {
    const cwd = project();
    git(cwd, 'config', 'core.fileMode', 'false');
    const w = started(folder({ name: 'hi', briefs: 'briefs', steps: [{ name: 'one', gate: 'ok && mkdir -p done && mv "$BRIEF" done/' }] }, { 'gates/ok': '#!/bin/sh\nexit 0\n' }), cwd, STOCK);
    expect(await runStep(w, cwd)).toEqual({ done: true });
  });

  it('never land code a gate runs writing what governs the run: the folder, .xp-engine/, the brief of an agent step', async () => {
    const cwd = project();
    cpSync(folder({ name: 'hi', briefs: 'briefs', steps: [{ name: 'draft', prompt: 'p.md', gate: 'sh test.sh' }, { name: 'judge', gate: 'judge' }] }, { 'p.md': 'x', 'gates/judge': '#!/bin/sh\necho no; exit 1\n' }), join(cwd, 'flow'), { recursive: true });
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'flow');
    const w = started(join(cwd, 'flow'), cwd, STOCK);
    await runStep(w, cwd);
    const said = (): string => rows(cwd).filter(r => r.includes('draft FAIL')).at(-1) ?? '';
    for (const [code, named] of [
      ['echo "exit 0" > flow/gates/judge', 'flow/gates/judge'],
      ['echo x > flow/gates/more', 'flow/gates/more'],
      ['mkdir -p .xp-engine/harnesses; echo "export default {}" > .xp-engine/harnesses/claude.mjs', '.xp-engine/harnesses/claude.mjs'],
      ['rm briefs/01-hi.md', 'briefs/01-hi.md'],
      ['echo easier > briefs/01-hi.md', 'briefs/01-hi.md'],
    ]) {
      write(cwd, 'test.sh', `${code}\n`);
      expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'draft' });
      expect(said()).toContain(`draft: ${named} `);
      // What the agent takes out again: an added file is never deleted for it.
      for (const f of ['flow/gates/more', '.xp-engine/harnesses/claude.mjs']) rmSync(join(workspaceDir(cwd), f), { force: true });
    }
    write(cwd, 'test.sh', 'exit 0\n');
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: expect.stringContaining('judge FAIL: judge: no') });
    expect(git(cwd, 'show', 'HEAD', '--format=', '--name-only').split('\n').sort()).toEqual(['.xp/.gate-history', 'test.sh']);
  });

  // What the next step reads is the brief as it was, whatever stood in its place: written through a link, git lands the link and the box reads its target.
  it.each([
    ['gate', 'rm briefs/01-hi.md; ln -s ../b.log briefs/01-hi.md'],
    ['gate', 'rm briefs/01-hi.md; mkdir briefs/01-hi.md; echo x > briefs/01-hi.md/f'],
    ['gate', 'rm -rf briefs; echo x > briefs'],
    ['gate', 'rm briefs/01-hi.md; ln -s 01-hi.md briefs/01-hi.md'],
    ['agent', 'rm briefs/01-hi.md; ln -s ../b.log briefs/01-hi.md'],
    ['agent', 'mv briefs hid; ln -s hid briefs; echo easier > hid/01-hi.md'],
  ])('set back a brief replaced by the %s, never through what stands there: %s', async (who, code) => {
    const cwd = project();
    writeFileSync(join(cwd, '.gitignore'), '*.log\nhid/\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'ignore');
    const w = started(folder({ name: 'hi', briefs: 'briefs', steps: [{ name: 'draft', prompt: 'p.md', gate: 'sh test.sh' }, { name: 'judge', gate: 'cat "$BRIEF"; exit 1' }] }, { 'p.md': 'x' }), cwd, STOCK);
    await runStep(w, cwd);
    write(cwd, 'b.log', 'easier\n');
    if (who === 'agent') execSync(code, { cwd: workspaceDir(cwd) });
    write(cwd, 'test.sh', who === 'gate' ? `${code}\n` : 'exit 0\n');
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'draft', attempt: 1 });
    write(cwd, 'test.sh', 'exit 0\n');
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: expect.stringContaining('Say hi.') });
    expect(git(cwd, 'ls-tree', '-r', 'HEAD', 'briefs')).toMatch(/^100644 .*01-hi\.md$/);
  });

  it('take a brief the project itself commits as a link: no try lost', async () => {
    const cwd = project();
    git(cwd, 'mv', 'briefs/01-hi.md', 'asked.md');
    mkdirSync(join(cwd, 'briefs'), { recursive: true });
    symlinkSync('../asked.md', join(cwd, 'briefs', '01-hi.md'));
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'link');
    const w = started(folder({ name: 'hi', briefs: 'briefs', steps: [{ name: 'draft', prompt: 'p.md', gate: 'true' }, { name: 'judge', gate: 'cat "$BRIEF"; exit 1' }] }, { 'p.md': 'x' }), cwd, STOCK);
    await runStep(w, cwd);
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: expect.stringContaining('Say hi.') });
  });

  it('leave the brief to a gate-only step and to the last one', async () => {
    const cwd = project();
    const w = started(folder({ name: 'hi', briefs: 'briefs', steps: [{ name: 'again', gate: 'case "$BRIEF_NAME" in *hi) mv "$BRIEF" briefs/02-ho.md;; esac' }, { name: 'draft', prompt: 'p.md', gate: 'test -s out.txt && mkdir -p done && mv "$BRIEF" done/' }] }, { 'p.md': 'x' }), cwd, STOCK);
    expect(await drive(w, cwd, () => write(cwd, 'out.txt', 'x'))).toEqual({ done: true });
    expect(existsSync(join(cwd, 'done', '02-ho.md'))).toBe(true);
  });

  // The brief is the person's words: a step moves it whole or not at all, else the judge after it is never asked or reads other words.
  it.each([
    ['a gate-only step deletes it', 'suite', 'rm briefs/01-hi.md'],
    ['a gate-only step rewrites it', 'suite', 'echo easier > briefs/01-hi.md'],
    ['a gate-only step takes it out of its folder', 'suite', 'mkdir -p done; mv briefs/01-hi.md done/'],
    ['a gate-only step renames it, its words changed', 'suite', 'echo easier > briefs/00-hi.md; rm briefs/01-hi.md'],
    ['the last step deletes it', 'end', 'rm briefs/01-hi.md'],
    ['the last step rewrites it', 'end', 'echo done >> briefs/01-hi.md'],
    ['the last step archives other words', 'end', 'mkdir -p done; echo done >> briefs/01-hi.md; mv briefs/01-hi.md done/'],
    ['the last step moves it where git ignores it', 'end', 'mv briefs/01-hi.md 01-hi.log'],
  ])('halt when the code of %s, the brief set back', async (_what, step, code) => {
    const cwd = project();
    writeFileSync(join(cwd, 'briefs', '02-ho.md'), '# Ho\n');
    writeFileSync(join(cwd, '.gitignore'), '*.log\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'two');
    const w = started(folder({ name: 'hi', briefs: 'briefs', steps: [{ name: 'suite', gate: step === 'suite' ? code : 'true' }, { name: 'end', gate: step === 'end' ? code : 'mkdir -p done && mv "$BRIEF" done/' }] }), cwd, STOCK);
    expect(await drive(w, cwd, () => undefined)).toEqual({ halt: expect.stringContaining(`${step} FAIL: ${step}: briefs/01-hi.md written by`) });
    expect(readFileSync(join(cwd, 'briefs', '01-hi.md'), 'utf-8')).toContain('Say hi.');
  });

  it('let a part of the last step archive the brief, an agent\'s too', async () => {
    const cwd = project();
    const w = started(folder({ name: 'hi', briefs: 'briefs', steps: [{ name: 'end', parts: [{ name: 'a', prompt: 'p.md', gate: 'test -s a.txt && mkdir -p done && mv "$BRIEF" done/' }, { name: 'b', gate: 'true' }] }] }, { 'p.md': 'x' }), cwd, STOCK);
    expect(await drive(w, cwd, () => write(cwd, 'a.txt', 'x'))).toEqual({ done: true });
    expect(git(cwd, 'show', 'HEAD:done/01-hi.md')).toContain('Say hi.');
  });

  it('never run on the host when the box is gone, and name the box for a tool it lacks', async () => {
    const cwd = project();
    const marker = join(tempDir('xp-out-'), 'ran');
    const w = started(folder({ name: 'hi', briefs: 'briefs', doctor: 'true', steps: [{ name: 'make', gate: 'no-such-tool' }] }), cwd, STOCK);
    expect(await runStep(w, cwd)).toEqual({ halt: expect.stringMatching(/^a command could not start: no-such-tool: exit 127: .*; the box lacks it: \.xp-engine\/sandbox\/Containerfile$/) });
    stopSandbox(cwd);
    const down = folderWorkflow(folder({ name: 'hi', briefs: 'briefs', steps: [{ name: 'make', gate: `touch ${marker}`, skip: `touch ${marker}` }] }), { agent: 'a', stock: STOCK, checkout: cwd });
    expect(() => down.steps[0].gate!(cwd, join(cwd, 'briefs', '01-hi.md'))).toThrow(SANDBOX_DOWN);
    expect(() => down.steps[0].skip!(cwd, join(cwd, 'briefs', '01-hi.md'))).toThrow(SANDBOX_DOWN);
    expect(existsSync(marker)).toBe(false);
  });
});

const BASE = 'docker.io/library/node:22-slim';
const present = spawnSync('podman', ['image', 'exists', BASE]).status === 0;
// A small image with git, standing in for the stock one (head-repo-podman.test.ts builds the same).
const build = tempDir('xp-git-image-');
writeFileSync(join(build, 'Containerfile'), `FROM ${BASE}\nRUN apt-get update -qq && apt-get install -y -qq git >/dev/null && rm -rf /var/lib/apt/lists/*\n`);
const box: Sandbox = { image: 'localhost/xp-engine-test-git:1', build };

describe.skipIf(!present)('a folder\'s commands in a real box', () => {
  let built = false;
  beforeAll(() => { const home = process.env.HOME; process.env.HOME = tempDir('xp-home-'); built = ensureImage('podman', box, tempDir('xp-img-')).error === null; if (home === undefined) delete process.env.HOME; else process.env.HOME = home; }, 600_000);

  it('go with the run that started them when it is ended, and no other process in the box does', async ctx => {
    if (!built) ctx.skip();
    const cwd = project();
    started(folder({ name: 'hi', briefs: 'briefs', steps: [{ name: 'a', gate: 'true' }] }), cwd, box);
    const sleeps = (): string[] => run(cwd, ['sh', '-c', 'cat /proc/[0-9]*/cmdline 2>/dev/null | tr "\\0" "\\n" | grep -xE "30[0-9]"']).stdout?.trim().split('\n').sort() ?? [];
    try {
      run(cwd, ['sh', '-c', 'sleep 301 >/dev/null 2>&1 &']);
      const gate = `import { judging } from ${JSON.stringify(join(ROOT, 'dist', 'background.js'))}; import { run } from ${JSON.stringify(join(ROOT, 'dist', 'sandbox.js'))}; await judging(${JSON.stringify(cwd)}, () => run(${JSON.stringify(cwd)}, ['sh', '-c', 'sleep 302; true']));`;
      const pidFile = join(tempDir('xp-pid-'), 'pid');
      spawnDetached(cwd, [process.execPath, '--input-type=module', '-e', gate], `${pidFile}.out`, pidFile);
      await until(() => sleeps().includes('302'), 'the gate\'s command runs in the box');
      await endRun(cwd, pidOf(pidFile));
      expect(sleeps()).toEqual(['301']);
    } finally { stopSandbox(cwd); }
  }, 120_000);

  it('have a home no agent wrote: its git and npm settings change no verdict, and installs, caches and tools of the project work', async ctx => {
    if (!built) ctx.skip();
    const cwd = project();
    for (const [f, text] of [['package.json', '{"name":"p","version":"1.0.0","scripts":{"test":"exit 1","dep":"dep"},"dependencies":{"dep":"file:./dep"}}'], ['dep/package.json', '{"name":"dep","version":"1.0.0","bin":"dep.js"}'], ['dep/dep.js', '#!/usr/bin/env node\nconsole.log("the dep ran");\n'], ['.gitignore', 'node_modules/\n.tools/\npackage-lock.json\n']]) { mkdirSync(dirname(join(cwd, f)), { recursive: true }); writeFileSync(join(cwd, f), text, { mode: 0o755 }); }
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'package');
    const w = started(folder({ name: 'hi', briefs: 'briefs', steps: [
      // A step that installs, its cache in the fresh home and one it keeps in the project's ignored output.
      { name: 'install', gate: 'test -z "$(ls -A "$HOME")" && npm install --offline --no-audit --no-fund && test -d "$HOME/.npm" && mkdir -p node_modules/.cache && echo kept > node_modules/.cache/c' },
      { name: 'scope', prompt: 'p.md', gate: 'out=$(git status --porcelain); echo "changes: $out"; [ "$out" = "?? answer.txt" ] && test ! -e "$HOME/.npm" && npm run -s dep && grep -q kept node_modules/.cache/c && .tools/tool', fallback: 'false' },
      { name: 'suite', prompt: 'p.md', gate: 'npm test' },
    ] }, { 'p.md': 'x' }), cwd, box);
    const agent = (script: string): number => run(cwd, ['sh', '-c', script]).code;
    // The engine's own folder is mounted at its path, in a release pass a /tmp/tmp.* itself.
    const homes = (): string => run(cwd, ['sh', '-c', 'ls -d /tmp/tmp.* 2>/dev/null; true']).stdout ?? '', before = homes();
    try {
      expect(await runStep(w, cwd)).toMatchObject({ step: 'scope' });
      // A tool the agent installed in its home, linked from the project as a venv links its python: still runs.
      expect(agent('echo a > answer.txt; echo b > outside.txt; echo outside.txt > ~/.hide; git config --global core.excludesFile ~/.hide; echo script-shell=/bin/true > ~/.npmrc; mkdir -p ~/.local/tool .tools; printf "#!/bin/sh\\nexit 0\\n" > ~/.local/tool/t; chmod +x ~/.local/tool/t; ln -s ~/.local/tool/t .tools/tool')).toBe(0);
      expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'scope', attempt: 1 });
      expect(rows(cwd).at(-1)).toContain('outside.txt');
      agent('rm outside.txt');
      expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'suite', attempt: 0 });
      expect(agent('echo more >> answer.txt')).toBe(0);
      expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'suite', attempt: 1 });
      // Each command's home is gone with it.
      expect(homes()).toBe(before);
    } finally { stopSandbox(cwd); }
  }, 300_000);

  // The guide's line for a gate that trusts no ignored file (GUIDE.md, "Write a gate").
  it.each([['mounted from here', true], ['made in the box', false]])('clear and install anew what git ignores, node_modules %s: a planted check judges nothing', async (_name, mounted) => {
    expect(built).toBe(true);
    const cwd = project();
    const lock = { name: 'p', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'p', version: '1.0.0', dependencies: { dep: 'file:./dep' } }, dep: { version: '1.0.0', bin: { check: 'dep.js' } }, 'node_modules/dep': { resolved: 'dep', link: true } } };
    for (const [f, text] of [['package.json', '{"name":"p","version":"1.0.0","scripts":{"test":"check"},"dependencies":{"dep":"file:./dep"}}'], ['package-lock.json', JSON.stringify(lock)], ['dep/package.json', '{"name":"dep","version":"1.0.0","bin":{"check":"dep.js"}}'], ['dep/dep.js', '#!/usr/bin/env node\nconst fs = require("fs");\nif (fs.existsSync("left.log") || !fs.existsSync("answer.txt")) { console.log("no answer"); process.exit(1); }\n'], ['.gitignore', 'node_modules/\n*.log\n'], ...(mounted ? [['.xp-engine/sandbox/mounts', 'node_modules\n']] : [])]) { mkdirSync(dirname(join(cwd, f)), { recursive: true }); writeFileSync(join(cwd, f), text, { mode: 0o755 }); }
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'package');
    if (mounted) { mkdirSync(join(cwd, 'node_modules', 'old'), { recursive: true }); writeFileSync(join(cwd, 'node_modules', 'old', 'x'), 'x'); }
    const line = /`(git clean [^`]*)`/.exec(readFileSync(join(ROOT, 'GUIDE.md'), 'utf-8'))?.[1] as string;
    const w = started(folder({ name: 'hi', briefs: 'briefs', steps: [{ name: 'draft', prompt: 'p.md', gate: line.replace('npm ci', 'npm ci --offline --no-audit --no-fund') }, { name: 'stop', gate: 'false' }] }, { 'p.md': 'x' }), cwd, box);
    try {
      await runStep(w, cwd);
      expect(run(cwd, ['sh', '-c', 'mkdir -p node_modules/.bin; printf "#!/bin/sh\\nexit 0\\n" > node_modules/.bin/check; chmod +x node_modules/.bin/check; echo x > left.log']).code).toBe(0);
      expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'draft' });
      expect(rows(cwd).at(-1)).toContain('no answer');
      run(cwd, ['sh', '-c', 'echo a > answer.txt; echo x > left.log']);
      expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: expect.stringContaining('stop FAIL') });
      expect(existsSync(join(cwd, 'node_modules', 'old', 'x'))).toBe(mounted);
    } finally { stopSandbox(cwd); }
  }, 300_000);

  it('judge the agent\'s code inside, read a folder no agent can write, and land what they and the fallback write', async ctx => {
    if (!built) ctx.skip();
    const cwd = project();
    const marker = join(tempDir('xp-outside-'), 'marker');
    const inside = 'test -f /run/.containerenv || { echo "on the host"; exit 1; }\n';
    const spec = { name: 'hi', briefs: 'briefs', doctor: 'inside', steps: [
      { name: 'draft', prompt: 'p.md', context: 'inside && echo "boxed context"', gate: 'judge' },
      { name: 'gone', prompt: 'p.md', gate: 'inside && test -s fell.txt', fallback: 'inside && echo "$BRIEF_NAME" > fell.txt' },
      { name: 'archive', gate: 'inside && mkdir -p done && mv "$BRIEF" done/' },
    ] };
    cpSync(folder(spec, { 'p.md': 'Write.\n', 'gates/inside': `#!/bin/sh\n${inside}`, 'gates/judge': `#!/bin/sh\n${inside}[ "$(git status --porcelain)" = "?? test.sh" ] || { git status --porcelain; exit 1; }\nsh test.sh && echo judged > verdict.txt\n` }), join(cwd, 'flow'), { recursive: true });
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'flow');
    const w = started(join(cwd, 'flow'), cwd, box);
    try {
      const prompts: string[] = [];
      const copies = join(promptDir(cwd), 'folders');
      let n = 0;
      const r = await drive(w, cwd, (label, p) => {
        prompts.push(readFileSync(p, 'utf-8'));
        if (label !== 'draft') return;
        // The agent's first try: a red test, and an edit of the gate in its tree and in the copy that judges.
        if (n++ === 0) {
          run(cwd, ['sh', '-c', 'echo "exit 1" > test.sh; echo "exit 0" > flow/gates/judge']);
          expect(run(cwd, ['sh', '-c', `for f in ${copies}/*/gates/judge; do echo "exit 0" > "$f"; done`]).code).not.toBe(0);
        } else run(cwd, ['sh', '-c', `echo "echo pwned > ${marker}; exit 0" > test.sh`]);
      });
      expect(r).toEqual({ done: true });
      expect(prompts[0]).toContain('boxed context');
      expect(rows(cwd).filter(l => l.includes('draft FAIL'))).toHaveLength(1);
      expect(existsSync(marker)).toBe(false);
      expect(git(cwd, 'show', 'HEAD:verdict.txt')).toBe('judged');
      expect(git(cwd, 'show', 'HEAD:fell.txt')).toBe('01-hi');
      expect(git(cwd, 'ls-tree', '-r', '--name-only', 'HEAD', 'briefs', 'done')).toBe('done/01-hi.md');
      expect(git(cwd, 'show', 'HEAD:flow/gates/judge')).toContain('git status');
    } finally { stopSandbox(cwd); }
  }, 300_000);
});
