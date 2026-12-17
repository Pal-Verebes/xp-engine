// The sandbox's verbs: `session` (the harness's interactive command inside), `run` and `play` with every dispatch inside, the doctor's sandbox rows.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo, toyBrief } from './helpers/repo.js';
import { boxHome, fakeRuntime } from './helpers/runtime.js';
import { tempDir } from './helpers/temp-dir.js';
import { runVerb, sessionVerb } from '../src/headless.js';
import { main } from '../src/main.js';
import { sandboxUp, serverPidFile, startSandbox, stopSandbox } from '../src/sandbox.js';
import { pendingHandout } from '../src/artifacts.js';
import { workspaceDir } from '../src/workspace.js';
import { scratchDir } from '../src/scratch.js';
import { gateOf, type Workflow } from '../src/workflow.js';

const PLUGIN = { dir: join(import.meta.dirname, '..'), stopGate: 'xp-engine stop-gate' };
const IDLE = [process.execPath, '-e', 'setInterval(() => {}, 1e9)'];
const hasOut = (cwd: string) => gateOf([{ id: 'out', status: existsSync(join(cwd, 'out.txt')) ? 'PASS' : 'FAIL', message: 'out.txt missing' }]);
const boxed = (harness?: string): Workflow => ({
  name: 'xp', brief: toyBrief('work'), sandbox: () => ({ image: 'img:1' }),
  steps: [{ name: 'ready', gate: () => gateOf([]) }, { name: 'work', agent: 'xp-engine:agent', harness, context: () => 'Write out.txt.', gate: hasOut }],
});

let log = '';
let calls: () => string[][] = () => [];
const saved = { ...process.env };
beforeEach(() => {
  calls = fakeRuntime().calls;
  // The harness's CLI as the container would run it: where, as whom and with what it ran; it writes out.txt and exits with $CODE.
  const bin = tempDir('xp-claude-bin-');
  log = join(tempDir('xp-claude-log-'), 'log');
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho "pwd=$PWD home=$HOME args=$*" >> "${log}"\necho x > out.txt\nexit \${CODE:-0}\n`);
  chmodSync(join(bin, 'claude'), 0o755);
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.HOME = tempDir('xp-home-');
  delete process.env.CLAUDECODE;
  // A login for the run's check: the tests below that need none delete it.
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 't';
  delete process.env.ANTHROPIC_API_KEY;
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});
afterEach(() => { vi.restoreAllMocks(); process.env = { ...saved }; });

describe('the sandbox\'s verbs', () => {
  it('run: starts the sandbox, plays every dispatch inside, lands the workspace\'s work, and removes the sandbox and its relay server after', async () => {
    const cwd = repo();
    expect(await runVerb(() => boxed(), PLUGIN, undefined, IDLE)([], cwd)).toBe(0);
    expect(readFileSync(log, 'utf-8')).toMatch(new RegExp(`^pwd=${workspaceDir(cwd)} home=${boxHome(cwd)} args=-p Read `));
    expect(readFileSync(join(cwd, 'out.txt'), 'utf-8')).toBe('x\n');
    expect(sandboxUp(cwd)).toBe(false);
    expect(existsSync(serverPidFile(cwd))).toBe(false);
  });

  it('session: the harness\'s interactive command inside at the checkout\'s path, its exit code, the sandbox removed after', async () => {
    const cwd = repo();
    process.env.CODE = '7';
  // The box session on the harness's default model, as a headless agent: the box keeps no settings of its own.
    expect(await sessionVerb(() => boxed(), PLUGIN, IDLE)([], cwd)).toBe(7);
    expect(readFileSync(log, 'utf-8')).toBe(`pwd=${workspaceDir(cwd)} home=${boxHome(cwd)} args=--plugin-dir ${PLUGIN.dir} --dangerously-skip-permissions --model sonnet\n`);
    expect(sandboxUp(cwd)).toBe(false);
  });

  it('step: on the host beside the running box, exit 2 with the line that opens its session and nothing handed out; relayed from the box, it hands out', async () => {
    const e = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const o = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const cwd = repo();
    process.chdir(cwd);
    startSandbox(boxed(), cwd, PLUGIN.dir);
    try {
      expect(await main(boxed(), ['step'], {})).toBe(2);
      expect(e.mock.calls.map(c => String(c[0])).join('')).toMatch(new RegExp(`^the sandbox runs: drive it from its session, in a terminal: cd '${cwd}' && '.*' 'session'\\n$`));
      expect(pendingHandout(cwd)).toBeUndefined();
      process.env.XP_RELAYED = '1';
      expect(await main(boxed(), ['step'], {})).toBe(0);
      expect(o.mock.calls.map(c => String(c[0])).join('')).toMatch(/^\{"step":"work"/);
    } finally { stopSandbox(cwd); }
  });

  it('session: exit 2 when the workflow declares no sandbox', async () => {
    const e = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(await sessionVerb(() => ({ ...boxed(), sandbox: undefined }), PLUGIN, IDLE)([], repo())).toBe(2);
    expect(e.mock.calls[0][0]).toBe('session: the workflow declares no sandbox\n');
  });

  it('session and run: the doctor runs in the started sandbox first; a red row is printed, nothing starts, the sandbox is removed, exit 1', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    let up = false;
    const red = (): Workflow => ({ ...boxed(), doctor: cwd => { up = sandboxUp(cwd); return [{ id: 'suite', status: 'FAIL', message: 'pnpm: network refused' }]; } });
    const cwd = repo();
    expect(await sessionVerb(red, PLUGIN, IDLE)([], cwd)).toBe(1);
    expect(up).toBe(true);
    expect(out.mock.calls.map(c => String(c[0]))).toContain('FAIL suite: pnpm: network refused\n');
    expect(existsSync(log)).toBe(false);
    expect(sandboxUp(cwd)).toBe(false);
    expect(await runVerb(red, PLUGIN, undefined, IDLE)([], cwd)).toBe(1);
    expect(existsSync(log)).toBe(false);
    expect(sandboxUp(cwd)).toBe(false);
  });

  it('session and run: a red doctor appends a HALT row naming each red row; the plain doctor appends none', async () => {
    const red = (): Workflow => ({ ...boxed(), doctor: () => [{ id: 'leak api', status: 'FAIL', message: '39 MB left' }, { id: 'suite', status: 'PASS', message: 'green' }] });
    const cwd = repo();
    const last = () => readFileSync(join(cwd, '.xp/.gate-history'), 'utf-8').trimEnd().split('\n').at(-1);
    expect(await sessionVerb(red, PLUGIN, IDLE)([], cwd)).toBe(1);
    expect(last()).toMatch(/^\S+ 01-x HALT: doctor FAIL: leak api: 39 MB left$/);
    expect(await runVerb(red, PLUGIN, undefined, IDLE)([], cwd)).toBe(1);
    expect(readFileSync(join(cwd, '.xp/.gate-history'), 'utf-8').trimEnd().split('\n')).toHaveLength(2);
    process.chdir(cwd);
    expect(await main(red(), ['doctor'], {})).toBe(1);
    expect(readFileSync(join(cwd, '.xp/.gate-history'), 'utf-8').trimEnd().split('\n')).toHaveLength(2);
  });

  it("session: the driving session's own transcript is kept in the scratch's transcripts once the box stops", async () => {
    const cwd = repo();
    const bin = tempDir('xp-claude-bin-');
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\nmkdir -p "$HOME/.claude/projects/p" && echo said > "$HOME/.claude/projects/p/s1.jsonl"\n');
    chmodSync(join(bin, 'claude'), 0o755);
    process.env.PATH = `${bin}:${process.env.PATH}`;
    expect(await sessionVerb(() => boxed(), PLUGIN, IDLE)([], cwd)).toBe(0);
    const dir = join(scratchDir(cwd), 'transcripts');
    const kept = existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).filter(f => f.endsWith('s1.jsonl')) : [];
    expect(kept).toEqual([expect.stringMatching(/^stop-\d{8}T\d{6}Z\/p\/s1\.jsonl$/)]);
    expect(kept.map(f => readFileSync(join(dir, f), 'utf-8'))).toEqual(['said\n']);
    expect(existsSync(join(boxHome(cwd), '.claude', 'projects', 'p', 's1.jsonl'))).toBe(false);
  });

  it('session: a green doctor lets the session start', async () => {
    const cwd = repo();
    expect(await sessionVerb(() => ({ ...boxed(), doctor: () => [{ id: 'suite', status: 'PASS', message: 'green' }] }), PLUGIN, IDLE)([], cwd)).toBe(0);
    expect(readFileSync(log, 'utf-8')).toMatch(/--dangerously-skip-permissions/);
  });

  it('session: a doctor that throws is exit 2 with its message, the sandbox removed', async () => {
    const e = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const cwd = repo();
    expect(await sessionVerb(() => ({ ...boxed(), doctor: () => { throw new Error('xp.json: bad json'); } }), PLUGIN, IDLE)([], cwd)).toBe(2);
    expect(e.mock.calls.map(c => String(c[0]))).toContain('xp.json: bad json\n');
    expect(existsSync(log)).toBe(false);
    expect(sandboxUp(cwd)).toBe(false);
  });

  it('doctor: the sandbox row first, red without a runtime, and no login row', async () => {
    const o = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const cwd = repo();
    process.chdir(cwd);
    expect(await main(boxed(), ['doctor'], {})).toBe(0);
    expect(o.mock.calls.map(c => c[0])).toEqual(['PASS sandbox: podman img:1\n']);
    o.mockClear();
    process.env.OPENAI_API_KEY = 'o';
    expect(await main(boxed('codex'), ['doctor'], {})).toBe(0);
    expect(o.mock.calls.map(c => c[0])).toEqual(['PASS sandbox: podman img:1\n']);
    o.mockClear();
    expect(await main(boxed('opencode'), ['doctor'], {})).toBe(0);
    expect(o.mock.calls.map(c => c[0])).toEqual(['PASS sandbox: podman img:1\n']);
    o.mockClear();
    process.env.PATH = '';
    expect(await main(boxed(), ['doctor'], {})).toBe(1);
    expect(o.mock.calls.map(c => c[0])).toEqual(['FAIL sandbox: none (no podman or docker on PATH): install one, or turn the sandbox off ("sandbox": false)\n']);
  });

  it('xp-engine <folder> session: the folder\'s agents in the engine\'s box, the session inside; without a runtime exit 2 and nothing on the host', async () => {
    delete process.env.CI;
    const { cli } = await import('../src/cli.js');
    const cwd = repo();
    process.chdir(cwd);
    try {
      expect(await cli(['hello', 'session'])).toBe(0);
      expect(readFileSync(log, 'utf-8')).toContain('--dangerously-skip-permissions');
      // No runtime and nothing but git on PATH: the start is refused before anything runs.
      const bin = tempDir('xp-empty-');
      symlinkSync(spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).stdout.trim(), join(bin, 'git'));
      process.env.PATH = bin;
      const e = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      expect(await cli(['hello', 'session'])).toBe(2);
      expect(e.mock.calls.map(c => String(c[0])).join('')).toContain('no podman or docker on PATH');
    } finally { process.chdir(import.meta.dirname); }
  });

  it('refuses a run without a login, before the box starts', async () => {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const cwd = repo();
    expect(await runVerb(() => boxed(), PLUGIN, undefined, IDLE)([], cwd)).toBe(1);
    expect(out.mock.calls.map(c => String(c[0])).join('')).toContain('FAIL login: no login for claude: ');
    expect(calls().filter(c => c[0] === 'run')).toEqual([]);
  });

  it('stops on an unknown harness with its message', async () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(await runVerb(() => boxed('nope'), PLUGIN, undefined, IDLE)([], repo())).toBe(2);
    expect(String(err.mock.calls[0][0])).toMatch(/^unknown harness "nope"/);
  });

  it('opens a shell in the sandbox without a login', async () => {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    // The shell as the box would run it, without a terminal to wait on: it logs and ends.
    const bin = tempDir('xp-sh-bin-');
    writeFileSync(join(bin, 'sh'), `#!/bin/bash\necho "shell pwd=$PWD" >> "${log}"\n`);
    chmodSync(join(bin, 'sh'), 0o755);
    process.env.PATH = `${bin}:${process.env.PATH}`;
    const cwd = repo();
    expect(await sessionVerb(() => boxed(), PLUGIN, IDLE, ['sh'])([], cwd)).toBe(0);
    expect(readFileSync(log, 'utf-8')).toBe(`shell pwd=${workspaceDir(cwd)}\n`);
    const exec = calls().find(c => c[0] === 'exec' && c.includes('-it'));
    expect(exec?.slice(-1)).toEqual(['sh']);
    expect(exec).toEqual(expect.arrayContaining(['-w', cwd]));
  });

  it('starts the session with a first prompt', async () => {
    const cwd = repo();
    expect(await sessionVerb(() => boxed(), PLUGIN, IDLE)(['/xp:setup /p'], cwd)).toBe(0);
    expect(readFileSync(log, 'utf-8')).toBe(`pwd=${workspaceDir(cwd)} home=${boxHome(cwd)} args=--plugin-dir ${PLUGIN.dir} --dangerously-skip-permissions --model sonnet /xp:setup /p\n`);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(await sessionVerb(() => boxed(), PLUGIN, IDLE)(['a', 'b'], cwd)).toBe(2);
    expect(err.mock.calls[0][0]).toBe('Usage: session [<first prompt>]\n');
  });
});
