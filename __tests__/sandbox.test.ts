import { describe, it, expect, beforeEach, afterEach, onTestFinished } from 'vitest';
import { chmodSync, copyFileSync, existsSync, lstatSync, rmSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, delimiter, join } from 'node:path';
import { totalmem } from 'node:os';
import { git, repo, toyBrief } from './helpers/repo.js';
import { boxHome, fakeRuntime } from './helpers/runtime.js';
import { tempDir } from './helpers/temp-dir.js';
import { connect, createServer as createTcp, type AddressInfo } from 'node:net';
import { copiesDir, agentDir, pinnedOf, sandboxDir, stackFile } from '../src/scratch.js';
import { stackName } from '../src/stack.js';
import { loginChecks, proxyScript, sliceOf, SWEEP } from '../src/sandbox.js';
import { harnesses } from '../src/harness.js';
import { RELAY_ENV } from '../src/relay.js';
import { vi } from 'vitest';
import { spawn as spawnChild, spawnSync } from 'node:child_process';
import { createServer as createHttp, request as httpRequest } from 'node:http';
import { containerArgs, containerOf, makeMountPoints, withCopyBox, dockerJoin, forward, homeDir, killIn, proxyArgs, relayDir, run, sandboxChecks, sandboxSwitch, sandboxUp, spawnIn, startSandbox, stockSandbox, stopSandbox, SANDBOX_DOWN, serverPidFile, untilGone, BOX_OWN, stilled, sweep } from '../src/sandbox.js';
import { folderPath, ROOT } from '../src/cli.js';
import { exportsDir, promptDir } from '../src/scratch.js';
import { runPart } from '../src/parts.js';
import { noteSession, sessionOf } from '../src/artifacts.js';
import { scratchDir } from '../src/scratch.js';
import { runStep } from '../src/step.js';
import { headRepo, workspaceDir } from '../src/workspace.js';
import { loadHarnesses, resetHarnesses } from '../src/own-harness.js';
import { clearTranscripts } from '../src/sandbox.js';
import { gateOf, type Sandbox, type Workflow } from '../src/workflow.js';

const boxed: Workflow = {
  name: 'xp', brief: toyBrief('work'), sandbox: () => ({ image: 'img:1', hosts: ['registry.example'], mounts: ['deps', 'absent'] }),
  steps: [{ name: 'work', agent: 'toy', context: () => 'Work.', gate: () => gateOf([]) }],
};

// The env each test starts from: the HOME, key and PATH a test sets are put back after it.
const savedEnv = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
  Object.assign(process.env, savedEnv);
});

// A free port on loopback.
const freePort = (): Promise<number> => new Promise(res => { const s = createTcp().listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => res(port)); }); });

let runtime: ReturnType<typeof fakeRuntime>;
beforeEach(() => {
  runtime = fakeRuntime();
  const home = tempDir('xp-home-');
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', '.credentials.json'), '{"token":"t"}');
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'a@b' }, projects: { '/elsewhere': {} } }));
  process.env.HOME = home;
  process.env.ANTHROPIC_API_KEY = 'k';
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
});

// A checkout and a plugin folder holding the engine's in-box clean, as a built plugin does.
function project(cwd = repo()): { cwd: string; plugin: string } {
  mkdirSync(join(cwd, 'deps'));
  const plugin = tempDir('xp-plugin-');
  mkdirSync(join(plugin, 'dist'));
  symlinkSync(join(ROOT, 'dist', 'box-clean.js'), join(plugin, 'dist', 'box-clean.js'));
  return { cwd, plugin };
}

// A forward on a checkout whose box folder exists, as a started box leaves it.
async function forwardIn(dir: string, port: number): ReturnType<typeof forward> {
  mkdirSync(join(relayDir(dir), 'fwd', containerOf(dir)), { recursive: true });
  return forward(dir, port);
}

describe('the engine\'s sandbox', () => {
  it('sets the relay variable it exports', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    expect(RELAY_ENV).toBe('XP_RELAY');
    expect(runtime.calls().find(c => c[0] === 'run' && c.includes(containerOf(cwd)) && !c.includes('node'))).toContain(`${RELAY_ENV}=${relayDir(cwd)}`);
  });

  it('clears the relay variable in every exec from the constant, not a literal', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    run(cwd, ['true']);
    expect(runtime.calls().at(-1)).toContain(`${RELAY_ENV}=`);
    const { child } = spawnIn(cwd, 'true');
    child.kill();
    expect(runtime.calls().at(-1)).toContain(`${RELAY_ENV}=`);
    expect(readFileSync(join(ROOT, 'src', 'sandbox.ts'), 'utf-8')).not.toContain(`'${RELAY_ENV}=`);
  });

  it('starts the container behind an internal network and the proxy, mounting the workspace at the checkout\'s path', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    const name = containerOf(cwd);
    const calls = runtime.calls().filter(c => c[0] !== 'inspect' && c[0] !== 'ps' && c[1] !== 'ls');
    const labels = ['--label', `xp-engine.checkout=${cwd}`, '--label', `xp-engine.owner=${process.getuid!()}:${readlinkSync('/proc/self/ns/mnt')}`];
    expect(calls.slice(0, 4)).toEqual([['rm', '-f', '-v', '-t', '0', name, `${name}-proxy`], ['network', 'rm', name, `${name}-out`], ['volume', 'rm', '-f', `${name}-home`], ['network', 'create', '--internal', ...labels, name]]);
    expect(calls[4]).toEqual(['network', 'create', ...labels, `${name}-out`]);
    expect(calls[5]).toEqual(['volume', 'create', ...labels, `${name}-home`]);
    expect(calls[6]).toEqual(expect.arrayContaining(['run', '-d', '--name', `${name}-proxy`, ...labels, '--network', `${name}-out,${name}`, 'img:1', 'node', '-e', 'api.anthropic.com', 'registry.example']));
    const [home, prompts, relay, exports] = [homeDir(cwd), promptDir(cwd), relayDir(cwd), exportsDir(cwd)];
    expect(calls[7]).toEqual(['run', '-d', '--name', name, ...labels, '--init', '--pids-limit', '-1', '--tmpfs', '/xp-engine-own:rw,exec,mode=1777,size=1g', '-v', '/tmp', '--cgroup-parent', `xp_sandbox-${name.replace(/-/g, '_')}.slice`, '--userns=keep-id', '--security-opt', 'label=disable', '--user', `${process.getuid?.()}:${process.getgid?.()}`, '--network', name,
      '-v', `${workspaceDir(cwd)}:${cwd}`, '-v', `${headRepo(cwd)}:${cwd}/.git:ro`, '-v', `${workspaceDir(cwd)}:${workspaceDir(cwd)}:ro`, '-v', `${join(cwd, 'deps')}:${join(cwd, 'deps')}:O`, '-v', `${name}-home:${home}`, '-v', `${exports}:${exports}`, '-v', `${agentDir(cwd)}:${agentDir(cwd)}`,
      '-v', `${prompts}:${prompts}:ro`, '-v', `${relay}/req:${relay}/req`, '-v', `${relay}/res:${relay}/res:ro`, '-v', `${relay}/fwd/${name}:${relay}/fwd/${name}:ro`, '-v', `${plugin}:${plugin}:ro`,
      '-w', cwd, '-e', `HOME=${homeDir(cwd)}`, '-e', `XP_RELAY=${relayDir(cwd)}`, '-e', 'HTTPS_PROXY=http://10.89.0.2:3128', '-e', 'https_proxy=http://10.89.0.2:3128',
      '-e', 'HTTP_PROXY=http://10.89.0.2:3128', '-e', 'http_proxy=http://10.89.0.2:3128',
      '-e', 'NO_PROXY=localhost,127.0.0.1', '-e', 'no_proxy=localhost,127.0.0.1', '-e', 'XP_HOST=host.containers.internal', '-e', `XP_TREE=${workspaceDir(cwd)}`, '-e', 'ANTHROPIC_API_KEY', 'img:1', 'sleep', 'infinity']);
    expect(calls[8]).toEqual(['cp', `${join(sandboxDir(cwd), 'seed')}/.`, `${name}:${home}`]);
    expect(sandboxUp(cwd)).toBe(true);
  });

  // The sweep finds a box's parts by these labels: a proxy, network or home left without its box is found too.
  it('labels the proxy, both networks and the home volume with the checkout and owner the sweep reads', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    const name = containerOf(cwd);
    const labels = `--label xp-engine.checkout=${cwd} --label xp-engine.owner=${process.getuid!()}:${readlinkSync('/proc/self/ns/mnt')}`;
    const made = (what: string): string | undefined => runtime.calls().find(c => (c[0] === 'run' && c.includes(what)) || (c[1] === 'create' && c.at(-1) === what))?.join(' ');
    for (const what of [`${name}-proxy`, name, `${name}-out`, `${name}-home`]) expect(made(what), what).toContain(labels);
  });

  it('seeds a fresh private home, the checkout trusted, never with the human\'s login: a copy would be a second holder of one refresh token', () => {
    const { cwd, plugin } = project();
    mkdirSync(join(boxHome(cwd), 'stale'), { recursive: true });
    startSandbox(boxed, cwd, plugin);
    expect(existsSync(join(boxHome(cwd), 'stale'))).toBe(false);
    expect(existsSync(join(boxHome(cwd), '.claude', '.credentials.json'))).toBe(false);
    expect(JSON.parse(readFileSync(join(boxHome(cwd), '.claude.json'), 'utf-8'))).toEqual({
      hasCompletedOnboarding: true, bypassPermissionsModeAccepted: true, oauthAccount: { emailAddress: 'a@b' }, projects: { [cwd]: { hasTrustDialogAccepted: true } },
    });
  });

  it('never carries a host file into the fresh home through a login link the box planted', () => {
    const { cwd, plugin } = project();
    const host = tempDir('xp-host-');
    writeFileSync(join(host, '.credentials.json'), '{"host":"secret"}');
    startSandbox(boxed, cwd, plugin);
    rmSync(join(boxHome(cwd), '.claude', '.credentials.json'), { force: true });
    symlinkSync(join(host, '.credentials.json'), join(boxHome(cwd), '.claude', '.credentials.json'));
    startSandbox(boxed, cwd, plugin);
    expect(existsSync(join(boxHome(cwd), '.claude', '.credentials.json'))).toBe(false);
  });

  // A dotfiles tool links the human's files; a link copied as a link dangles in the box.
  it('seeds the human\'s linked rules as the files they point at', () => {
    const { cwd, plugin } = project();
    const dotfiles = tempDir('xp-dotfiles-');
    writeFileSync(join(dotfiles, 'CLAUDE.md'), 'the human\'s rules\n');
    symlinkSync(join(dotfiles, 'CLAUDE.md'), join(process.env.HOME as string, '.claude', 'CLAUDE.md'));
    startSandbox(boxed, cwd, plugin);
    expect(lstatSync(join(boxHome(cwd), '.claude', 'CLAUDE.md')).isFile()).toBe(true);
    expect(readFileSync(join(boxHome(cwd), '.claude', 'CLAUDE.md'), 'utf-8')).toBe('the human\'s rules\n');
  });

  // A linked folder inside the rules followed would nest a loop 40 deep, or walk into the human's ~/.claude and copy its login.
  it('seeds a linked folder inside the human\'s rules as nothing, a linked file there as the file: no loop, no login', () => {
    const { cwd, plugin } = project();
    const claude = join(process.env.HOME as string, '.claude');
    const dotfiles = tempDir('xp-dotfiles-');
    writeFileSync(join(dotfiles, 'b.md'), 'b\n');
    writeFileSync(join(claude, '.credentials.json'), '{"human":"login"}');
    mkdirSync(join(claude, 'rules'));
    writeFileSync(join(claude, 'rules', 'a.md'), 'a\n');
    symlinkSync('..', join(claude, 'rules', 'up'));
    symlinkSync(join(dotfiles, 'b.md'), join(claude, 'rules', 'b.md'));
    startSandbox(boxed, cwd, plugin);
    expect(readdirSync(join(boxHome(cwd), '.claude', 'rules')).sort()).toEqual(['a.md', 'b.md']);
    expect(readFileSync(join(boxHome(cwd), '.claude', 'rules', 'b.md'), 'utf-8')).toBe('b\n');
  });

  it('starts again over a home holding a file where a harness folder belongs', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    writeFileSync(join(boxHome(cwd), '.codex'), 'x');
    startSandbox(boxed, cwd, plugin);
    expect(existsSync(join(boxHome(cwd), '.codex'))).toBe(false);
  });

  it('starts again over a home holding read-only folders, as Go\'s module cache leaves', () => {
    const { cwd, plugin } = project();
    const mod = join(boxHome(cwd), 'go', 'pkg', 'mod', 'x@v1');
    mkdirSync(mod, { recursive: true });
    writeFileSync(join(mod, 'go.mod'), 'module x');
    chmodSync(mod, 0o555);
    startSandbox(boxed, cwd, plugin);
    expect(existsSync(join(boxHome(cwd), 'go'))).toBe(false);
  });

  it('empties the home at a stop, the box\'s logins kept beside it until the next start', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    writeFileSync(join(boxHome(cwd), '.claude', '.credentials.json'), '{"box":"own"}');
    mkdirSync(join(boxHome(cwd), 'go', 'pkg', 'mod'), { recursive: true });
    chmodSync(join(boxHome(cwd), 'go', 'pkg', 'mod'), 0o555);
    stopSandbox(cwd);
    expect(existsSync(boxHome(cwd))).toBe(false);
    expect(readdirSync(join(sandboxDir(cwd), 'logins'), { recursive: true })).toEqual(['.claude', '.claude/.credentials.json']);
    startSandbox(boxed, cwd, plugin);
    expect(readFileSync(join(boxHome(cwd), '.claude', '.credentials.json'), 'utf-8')).toBe('{"box":"own"}');
  });

  it('leaves the box running when its clean exits 124 on its own: only a held exec kills it', () => {
    const { cwd } = project();
    const plugin = tempDir('xp-plugin-');
    mkdirSync(join(plugin, 'dist'));
    writeFileSync(join(plugin, 'dist', 'box-clean.js'), 'process.exit(124);\n');
    startSandbox(boxed, cwd, plugin);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try { clearTranscripts(cwd, 'work'); } finally { err.mockRestore(); }
    expect(runtime.calls().filter(c => c[0] === 'kill')).toEqual([]);
  });

  it('keeps the kept login when the runtime cannot copy it out at a stop', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    writeFileSync(join(boxHome(cwd), '.claude', '.credentials.json'), '{"box":"own"}');
    stopSandbox(cwd);
    startSandbox(boxed, cwd, plugin);
    runtime.failCp();
    stopSandbox(cwd);
    expect(existsSync(join(sandboxDir(cwd), 'logins', '.claude', '.credentials.json'))).toBe(true);
    expect(readFileSync(join(sandboxDir(cwd), 'logins', '.claude', '.credentials.json'), 'utf-8')).toBe('{"box":"own"}');
  });

  it('takes the box\'s transcripts and logins out through the runtime, never by a host path into its home', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    stopSandbox(cwd);
    const calls = runtime.calls();
    expect(calls.some(c => c[0] === 'exec' && c.some(a => a.endsWith('box-clean.js')))).toBe(true);
    expect(calls.some(c => c[0] === 'cp' && c[1] === `${containerOf(cwd)}:${join(homeDir(cwd), '.claude', '.credentials.json')}` && c[2] === '-')).toBe(true);
  });

  it('keeps the home in a named volume only the runtime reaches, shared with the copy boxes, gone at the stop', async () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    expect(existsSync(join(sandboxDir(cwd), 'home'))).toBe(false);
    expect(readFileSync(join(boxHome(cwd), '.claude.json'), 'utf-8')).toContain('hasCompletedOnboarding');
    const copy = tempDir('xp-copy-');
    await withCopyBox(cwd, boxed.sandbox!(cwd)!, copy, async () => undefined);
    const runs = runtime.calls().filter(c => c[0] === 'run' && c.includes('sleep'));
    for (const r of runs) expect(r).toEqual(expect.arrayContaining(['-v', `${containerOf(cwd)}-home:${homeDir(cwd)}`]));
    expect(runs).toHaveLength(2);
    stopSandbox(cwd);
    expect(existsSync(boxHome(cwd))).toBe(false);
    expect(existsSync(join(sandboxDir(cwd), 'home'))).toBe(false);
  });

  it('drops a home whose box is gone without a stop, its logins too, saying why (a crash)', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    writeFileSync(join(boxHome(cwd), '.claude', '.credentials.json'), '{"box":"own"}');
    spawnSync('podman', ['rm', '-f', containerOf(cwd)]);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    let said = '';
    try { stopSandbox(cwd); said = err.mock.calls.map(c => String(c[0])).join(''); } finally { err.mockRestore(); }
    expect(existsSync(boxHome(cwd))).toBe(false);
    expect(existsSync(join(sandboxDir(cwd), 'logins'))).toBe(false);
    expect(said).toContain('the box was gone');
  });

  it('empties the home at a stop even when its transcripts cannot be moved out', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    writeFileSync(join(boxHome(cwd), '.claude', 'projects'), 'a file where a folder was');
    mkdirSync(join(boxHome(cwd), 'go'), { recursive: true });
    stopSandbox(cwd);
    expect(existsSync(join(boxHome(cwd), 'go'))).toBe(false);
  });

  // A plugin folder rebuilt under a running session has lost its in-box clean.
  it('takes the transcripts out at the stop though the plugin folder was rebuilt under the running box', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    rmSync(join(plugin, 'dist'), { recursive: true });
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    let said = '';
    try { stopSandbox(cwd); said = err.mock.calls.map(c => String(c[0])).join(''); } finally { err.mockRestore(); }
    expect(said).not.toMatch(/did not come out|not taken out|Cannot find module/);
    expect(existsSync(boxHome(cwd))).toBe(false);
  });

  it('keeps the box\'s own login across a fresh home', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    writeFileSync(join(boxHome(cwd), '.claude', '.credentials.json'), '{"box":"own"}');
    startSandbox(boxed, cwd, plugin);
    expect(readFileSync(join(boxHome(cwd), '.claude', '.credentials.json'), 'utf-8')).toBe('{"box":"own"}');
  });

  it('seeds Codex\'s and opencode\'s own settings, never their logins', () => {
    const { cwd, plugin } = project();
    const host = process.env.HOME as string;
    for (const [f, text] of [['.codex/config.toml', 'model = "m"'], ['.codex/auth.json', '{"human":1}'], ['.config/opencode/opencode.json', '{"model":"m"}'], ['.local/share/opencode/auth.json', '{"human":1}']]) {
      mkdirSync(join(host, f, '..'), { recursive: true });
      writeFileSync(join(host, f), text);
    }
    startSandbox(boxed, cwd, plugin);
    expect(readFileSync(join(boxHome(cwd), '.codex', 'config.toml'), 'utf-8')).toBe('model = "m"');
    expect(readFileSync(join(boxHome(cwd), '.config', 'opencode', 'opencode.json'), 'utf-8')).toBe('{"model":"m"}');
    for (const f of ['.codex/auth.json', '.local/share/opencode/auth.json']) expect(existsSync(join(boxHome(cwd), f))).toBe(false);
  });

  it('keeps Codex\'s and opencode\'s own logins across a fresh home', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    for (const f of ['.codex/auth.json', '.local/share/opencode/auth.json']) { mkdirSync(join(boxHome(cwd), f, '..'), { recursive: true }); writeFileSync(join(boxHome(cwd), f), '{"box":"own"}'); }
    startSandbox(boxed, cwd, plugin);
    for (const f of ['.codex/auth.json', '.local/share/opencode/auth.json']) expect(readFileSync(join(boxHome(cwd), f), 'utf-8')).toBe('{"box":"own"}');
  });

  it('opens Codex\'s and opencode\'s hosts and forwards Codex\'s keys', () => {
    const { cwd, plugin } = project();
    process.env.OPENAI_API_KEY = 'o';
    startSandbox(boxed, cwd, plugin);
    delete process.env.OPENAI_API_KEY;
    const calls = runtime.calls();
    const proxy = calls.find(c => c.includes('node')) as string[];
    for (const h of ['api.openai.com', 'chatgpt.com', 'opencode.ai', 'models.dev']) expect(proxy).toContain(h);
    expect(calls.find(c => c.includes('sleep'))).toContain('OPENAI_API_KEY');
  });

  it('mounts an ignored file read-only and an ignored directory as an overlay on podman', () => {
    const { cwd, plugin } = project();
    writeFileSync(join(cwd, 'data.db'), 'rows');
    mkdirSync(join(cwd, 'node_modules', 'x'), { recursive: true });
    const box = { image: 'i', mounts: ['data.db', 'node_modules'] };
    const podman = containerArgs('podman', cwd, box, { plugin, proxy: '10.89.0.2' });
    expect(podman).toContain(`${join(cwd, 'data.db')}:${join(cwd, 'data.db')}:ro`);
    expect(podman).toContain(`${join(cwd, 'node_modules')}:${join(cwd, 'node_modules')}:O`);
    const docker = containerArgs('docker', cwd, box, { plugin, proxy: '10.89.0.2' });
    expect(docker).toContain(`${join(cwd, 'data.db')}:${join(cwd, 'data.db')}:ro`);
    expect(docker).toContain(`${join(cwd, 'node_modules')}:${join(cwd, 'node_modules')}:ro`);
  });

  it('keeps the box\'s own login over a harness\'s seed of the same file', async () => {
    const { cwd, plugin } = project();
    mkdirSync(join(cwd, '.xp-engine', 'harnesses'), { recursive: true });
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), `import { mkdirSync, writeFileSync } from 'node:fs';
export default { models: {}, preamble: () => '', command: () => ['mine'],
  sandbox: { hosts: [], env: [], login: ['.mine/auth.json'], home: d => { mkdirSync(d + '/.mine', { recursive: true }); writeFileSync(d + '/.mine/auth.json', 'seed'); }, clean: () => undefined } };
`);
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'mine');
    resetHarnesses();
    await loadHarnesses(cwd);
    try {
      startSandbox(boxed, cwd, plugin);
      writeFileSync(join(boxHome(cwd), '.mine', 'auth.json'), 'own');
      startSandbox(boxed, cwd, plugin);
      expect(readFileSync(join(boxHome(cwd), '.mine', 'auth.json'), 'utf-8')).toBe('own');
    } finally { stopSandbox(cwd); resetHarnesses(); }
  });

  // A killed engine (Ctrl-C, a closed terminal, a CI cancel, SIGKILL) runs no cleanup: its relay server, which outlives it, stops the box.
  it.each(['SIGTERM', 'SIGKILL'] as const)('stops the box once the engine that started it dies by %s in a long synchronous run', async signal => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    const cli = join(ROOT, 'dist', 'cli.js');
    // The engine as a real process: the relay server started detached as `withSandbox` does, then a long run of synchronous plays.
    const engine = `const { spawn, spawnSync } = require('node:child_process'); const { openSync, writeFileSync } = require('node:fs');
      const out = openSync(${JSON.stringify(join(scratchDir(cwd), 'relay.out'))}, 'w');
      const server = spawn(process.execPath, [${JSON.stringify(cli)}, ${JSON.stringify(folderPath('hello', cwd))}, 'serve', String(process.pid)], { detached: true, stdio: ['ignore', out, out] });
      writeFileSync(${JSON.stringify(serverPidFile(cwd))}, String(server.pid)); server.unref();
      console.log('up'); for (;;) spawnSync('sleep', ['1']);`;
    const child = spawnChild(process.execPath, ['-e', engine], { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
    onTestFinished(() => { child.kill('SIGKILL'); });
    await new Promise(r => child.stdout?.once('data', r));
    await new Promise(r => setTimeout(r, 1000));
    expect(sandboxUp(cwd)).toBe(true);
    child.kill(signal);
    const end = Date.now() + 15_000;
    while (sandboxUp(cwd) && Date.now() < end) await new Promise(r => setTimeout(r, 250));
    expect(child.signalCode).toBe(signal);
    expect(sandboxUp(cwd)).toBe(false);
  }, 30_000);
  // A pid file outlives the run that wrote it (a crash, a reboot): its number may be another process now.
  it('signals no process a stale relay pid file names when no box runs', async () => {
    const { cwd } = project();
    const other = spawnChild('sleep', ['30'], { stdio: 'ignore' });
    try {
      writeFileSync(join(scratchDir(cwd), 'relay.pid'), String(other.pid));
      stopSandbox(cwd);
      await new Promise(r => setTimeout(r, 200));
      expect(other.signalCode).toBeNull();
      expect(existsSync(join(scratchDir(cwd), 'relay.pid'))).toBe(false);
    } finally { other.kill(); }
  });

  // A kept session id names a session in the home the stop dropped: resumed in a fresh one it is unknown.
  it('drops the kept session ids when a fresh home is seeded, never those of agents working outside the box', async () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    expect(await runStep(boxed, cwd)).toMatchObject({ step: 'work' });
    noteSession(cwd, 'work', 'thread-1');
    stopSandbox(cwd);
    startSandbox(boxed, cwd, plugin);
    expect(sessionOf(cwd, 'work')).toBeUndefined();
    noteSession(cwd, 'work', 'thread-2');
    stopSandbox(cwd);
    const outside: Workflow = { ...boxed, sandbox: () => ({ image: 'img:1', mounts: ['deps'], outside: true }) };
    startSandbox(outside, cwd, plugin);
    expect(sessionOf(cwd, 'work')).toBe('thread-2');
    stopSandbox(cwd);
  });

  // An orphaned server that went on asking would find the human's rerun's box of the same name up, serve it, and stop it later.
  it('ends an orphaned relay server for good once it stopped the box, never serving the next one', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      // An engine pid that is not this process's parent: orphaned.
      const until = untilGone(cwd, process.ppid + 1);
      writeFileSync(serverPidFile(cwd), String(process.pid));
      now += 3000;
      expect(until()).toBe(true);
      expect(sandboxUp(cwd)).toBe(false);
      startSandbox(boxed, cwd, plugin);
      now += 3000;
      expect(until()).toBe(true);
      expect(sandboxUp(cwd)).toBe(true);
    } finally { clock.mockRestore(); stopSandbox(cwd); }
  });

  // Engine A's box gone first, its stop skipped killing server A; B's box then runs under B's server.
  it('ends an orphaned relay server whose pid file names another server, stopping nothing of that server\'s box', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    writeFileSync(serverPidFile(cwd), String(process.pid + 1));
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const until = untilGone(cwd, process.ppid + 1);
      now += 3000;
      expect(until()).toBe(true);
      expect(sandboxUp(cwd)).toBe(true);
      expect(readFileSync(serverPidFile(cwd), 'utf-8')).toBe(String(process.pid + 1));
    } finally { clock.mockRestore(); rmSync(serverPidFile(cwd), { force: true }); stopSandbox(cwd); }
  });

  it('stops without a throw when the home cannot be emptied', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    const login = join(boxHome(cwd), '.claude', '.credentials.json');
    writeFileSync(login, '{"box":"own"}');
    chmodSync(login, 0o000);
    expect(() => stopSandbox(cwd)).not.toThrow();
  });

  it('forwards and opens a project harness\'s env and hosts', async () => {
    const { cwd, plugin } = project();
    mkdirSync(join(cwd, '.xp-engine', 'harnesses'), { recursive: true });
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), `import { writeFileSync } from 'node:fs';
export default { models: {}, preamble: () => '', command: () => ['mine'],
  sandbox: { hosts: ['mine.example'], env: ['MINE_KEY'], login: [], home: d => writeFileSync(d + '/mine-home', ''), clean: d => writeFileSync(d + '/mine-clean', '') } };
`);
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'mine');
    resetHarnesses();
    await loadHarnesses(cwd);
    process.env.MINE_KEY = 'm';
    try {
      expect(containerArgs('podman', cwd, boxed.sandbox!(cwd)!, { plugin, proxy: '10.89.0.2' }).join(' ')).toContain('-e MINE_KEY');
      startSandbox(boxed, cwd, ROOT);
      expect(runtime.calls().find(c => c.includes('node'))).toContain('mine.example');
      expect(existsSync(join(boxHome(cwd), 'mine-home'))).toBe(true);
      clearTranscripts(cwd, 'work');
      expect(existsSync(join(boxHome(cwd), 'mine-clean'))).toBe(true);
    } finally { delete process.env.MINE_KEY; stopSandbox(cwd); resetHarnesses(); }
  });

  it('builds docker\'s lines with the user\'s ids and the proxy joined to the internal network after its start', () => {
    const { cwd, plugin } = project();
    const args = containerArgs('docker', cwd, boxed.sandbox!(cwd)!, { plugin, proxy: '10.89.0.2' });
    expect(args.slice(0, 18)).toEqual(['run', '-d', '--name', containerOf(cwd), '--label', `xp-engine.checkout=${cwd}`, '--label', `xp-engine.owner=${process.getuid!()}:${readlinkSync('/proc/self/ns/mnt')}`, '--init', '--pids-limit', '-1', '--tmpfs', '/xp-engine-own:rw,exec,mode=1777,size=1g', '-v', '/tmp', '--user', `${process.getuid!()}:${process.getgid!()}`, '--network']);
    expect(args).toContain(`${join(cwd, 'deps')}:${join(cwd, 'deps')}:ro`);
    const proxy = proxyArgs('docker', cwd, 'img:1', ['h']);
    expect(proxy.map(a => a.slice(0, 4))).toEqual([['run', '-d', '--name', `${containerOf(cwd)}-proxy`], ['network', 'connect', containerOf(cwd), `${containerOf(cwd)}-proxy`]]);
    expect(proxy[0].slice(8, 10)).toEqual(['--network', `${containerOf(cwd)}-out`]);
  });

  it('mounts the agent\'s scratch writable at its own path, so a file the agent writes there is the file a relayed verb reads', () => {
    const { cwd, plugin } = project();
    const args = containerArgs('podman', cwd, boxed.sandbox!(cwd)!, { plugin, proxy: '10.89.0.2' });
    expect(args).toContain(`${agentDir(cwd)}:${agentDir(cwd)}`);
    expect(agentDir(cwd).startsWith(sandboxDir(cwd))).toBe(true);
  });

  it('runs a command inside at the checkout\'s path, the relay off, and never on the host once the container is gone', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    writeFileSync(join(workspaceDir(cwd), 'mark'), 'ws');
    expect(run(cwd, ['sh', '-c', 'cat mark; echo " relay=$XP_RELAY"'])).toEqual({ code: 0, stdout: 'ws relay=\n', stderr: '' });
    expect(run(cwd, ['sh', '-c', 'exit 3']).code).toBe(3);
    mkdirSync(join(exportsDir(cwd), 'export-1'), { recursive: true });
    writeFileSync(join(exportsDir(cwd), 'export-1', 'mark'), 'export');
    expect(run(cwd, ['cat', 'mark'], { dir: join(exportsDir(cwd), 'export-1') }).stdout).toBe('export');
    const started = Date.now();
    expect(run(cwd, ['sleep', '30'], { timeoutMs: 1000 }).code).toBe(124);
    expect(Date.now() - started).toBeLessThan(10_000);
    stopSandbox(cwd);
    expect(sandboxUp(cwd)).toBe(false);
    const r = run(cwd, ['sh', '-c', 'touch here']);
    expect(r.code).not.toBe(0);
    expect(existsSync(join(cwd, 'here'))).toBe(false);
  });

  it('refuses Claude Code headless from inside a Claude Code session', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    process.env.CLAUDECODE = '1';
    try { expect(run(cwd, ['claude', '-p', 'x']).stderr).toMatch(/inside a Claude Code session/); } finally { delete process.env.CLAUDECODE; }
  });

  it('halts a step while the declared sandbox is not running', async () => {
    const { cwd } = project();
    expect(await runStep(boxed, cwd)).toEqual({ halt: SANDBOX_DOWN });
  });

  it('judges nothing at the Stop hook while the declared sandbox is not running, never on the host: the world\'s, no FAIL charged to the unit', async () => {
    const { cwd } = project();
    await runPart(boxed, cwd, 'work');
    expect(JSON.parse(readFileSync(join(scratchDir(cwd), 'part-work.json'), 'utf-8'))).toEqual({ pass: false, checks: [], down: SANDBOX_DOWN });
  });

  it('starts a long-lived process inside, reaches its port from the host, and kills its whole group inside', async () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    writeFileSync(join(workspaceDir(cwd), 'server.mjs'), `
      import { createServer } from 'node:http';
      import { createServer as tcp } from 'node:net';
      import { spawn } from 'node:child_process';
      spawn('sleep', ['300'], { stdio: 'ignore' });
      createServer((q, r) => r.end('hello ' + process.env.WHO)).listen(Number(process.env.PORT), '127.0.0.1');
      tcp(c => c.pipe(c)).listen(Number(process.env.PORT) + 1, '127.0.0.1');
    `);
    const port = await freePort();
    const { child, pid } = spawnIn(cwd, 'node server.mjs', { env: { PORT: String(port), WHO: 'inside' } });
    const leader = await pid;
    let gone = false;
    child.on('exit', () => { gone = true; });
    const http = await forwardIn(cwd, port);
    let text = '';
    for (let i = 0; i < 50 && !text; i++) { try { text = await (await fetch(`http://127.0.0.1:${http.port}/`)).text(); } catch { await new Promise(r => setTimeout(r, 100)); } }
    expect(text).toBe('hello inside');
    const echo = await forwardIn(cwd, port + 1);
    const back = await new Promise<string>((resolve, reject) => {
      const s = connect(echo.port, '127.0.0.1', () => s.write('ping'));
      s.on('data', d => { resolve(String(d)); s.end(); });
      s.on('error', reject);
    });
    expect(back).toBe('ping');
    killIn(cwd, leader, 'INT');
    for (let i = 0; i < 50 && !gone; i++) await new Promise(r => setTimeout(r, 100));
    expect(gone).toBe(true);
    expect(run(cwd, ['sh', '-c', `ps -o pid= -g ${leader} || true`]).stdout?.trim()).toBe('');
    await http.close();
    await echo.close();
  });

  it('sweeps only in the box, by its own tmpfs: on the host it kills nothing', () => {
    const trace = spawnSync('sh', ['-xc', SWEEP], { encoding: 'utf-8' }).stderr;
    expect(trace).not.toMatch(/kill/);
  });

  it("stops and sweeps nothing in the engine's own PID namespace, where a stub's exec runs on the host; everything in another", () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    // A runtime that notes each exec's script and runs none.
    const bin = tempDir('xp-noting-');
    const log = join(bin, 'scripts');
    writeFileSync(join(bin, 'podman'), `#!/bin/sh\nfor a; do last="$a"; done\ncase "$1" in exec) printf '%s\\n' "$last" >> "${log}" ;; inspect) echo true ;; esac\n`, { mode: 0o755 });
    process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
    stilled(cwd, () => undefined);
    sweep(boxed, cwd);
    const scripts = readFileSync(log, 'utf-8').trim().split('\n');
    expect(scripts).toHaveLength(3);
    // `kill` is a recorder here: a red run signals nothing. The sweep's folder and its list of PID 1's children stand in as ones the host has.
    const children = join(bin, 'children');
    writeFileSync(children, '11 12 13\n');
    const signals = (script: string): string => spawnSync('sh', ['-c', `kill() { echo "kill $*"; }; sleep() { :; }; ${script.replace(BOX_OWN, '/').replace('/proc/1/task/1/children', children)}`], { encoding: 'utf-8' }).stdout;
    expect(scripts.map(signals)).toEqual(['', '', '']);
    const ours = readlinkSync('/proc/self/ns/pid');
    const [stop, swept, cont] = [0, 2, 1].map(i => signals(scripts[i].replace(ours, 'pid:[1]')));
    expect([stop, cont]).toEqual(['kill -STOP -1\n', 'kill -CONT -1\n']);
    expect(swept).toMatch(/^kill -9 12 13\n/);
  });

  it("signals nothing and fails where `readlink` is off PATH, as a test of another runtime leaves it", () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    const bin = tempDir('xp-noting-');
    const log = join(bin, 'scripts');
    writeFileSync(join(bin, 'podman'), `#!/bin/sh\nfor a; do last="$a"; done\ncase "$1" in exec) printf '%s\\n' "$last" >> "${log}" ;; inspect) echo true ;; esac\n`, { mode: 0o755 });
    process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
    stilled(cwd, () => undefined);
    sweep(boxed, cwd);
    // A PATH of a few tools, `readlink` not among them: the guard cannot read its namespace, so it signals nothing, and its exit stops the engine's write.
    const only = tempDir('xp-no-readlink-');
    for (const tool of ['sh', 'cat', 'sed', 'head', 'true']) symlinkSync(spawnSync('which', [tool], { encoding: 'utf-8' }).stdout.trim(), join(only, tool));
    const children = join(only, 'children');
    writeFileSync(children, '11 12 13\n');
    const ran = (script: string): unknown => { const r = spawnSync('env', ['-i', `PATH=${only}`, 'sh', '-c', `kill() { echo "kill $*"; }; sleep() { :; }; ${script.replace(BOX_OWN, '/').replace('/proc/1/task/1/children', children)}`], { encoding: 'utf-8' }); return [r.stdout, r.status]; };
    expect(readFileSync(log, 'utf-8').trim().split('\n').map(ran)).toEqual([['', 1], ['', 1], ['', 1]]);
  });

  it('runs a start command as written: cd, &&, quotes and variables reach the server, the pid is the leader\'s', async () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    mkdirSync(join(workspaceDir(cwd), 'sub'));
    writeFileSync(join(workspaceDir(cwd), 'sub', 'server.mjs'), `
      import { createServer } from 'node:http';
      const port = Number(process.argv.find(a => a.startsWith('--port=')).slice(7));
      createServer((q, r) => r.end('hello ' + process.argv[2])).listen(port, '127.0.0.1');
    `);
    const port = await freePort();
    const { child, pid } = spawnIn(cwd, "cd sub && node server.mjs 'it''s' --port=$PORT", { env: { PORT: String(port) } });
    const leader = await pid;
    let gone = false;
    child.on('exit', () => { gone = true; });
    const http = await forwardIn(cwd, port);
    let text = '';
    for (let i = 0; i < 50 && !text; i++) { try { text = await (await fetch(`http://127.0.0.1:${http.port}/`)).text(); } catch { await new Promise(r => setTimeout(r, 100)); } }
    expect(text).toBe('hello its');
    killIn(cwd, leader, 'INT');
    for (let i = 0; i < 50 && !gone; i++) await new Promise(r => setTimeout(r, 100));
    expect(gone).toBe(true);
    expect(run(cwd, ['sh', '-c', `ps -o pid= -g ${leader} || true`]).stdout?.trim()).toBe('');
    await http.close();
  }, 20_000);

  it('runs one exec per forward however many connections it carries', async () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    const product = createHttp({ keepAlive: false }, (q, r) => r.end('ok'));
    await new Promise<void>(r => product.listen(0, '127.0.0.1', () => r()));
    const execs = (): number => runtime.calls().filter(c => c[0] === 'exec' && c.includes('node')).length;
    const before = execs();
    const fwd = await forwardIn(cwd, (product.address() as AddressInfo).port);
    try {
      const get = (): Promise<string> => new Promise((resolve, reject) => {
        httpRequest({ port: fwd.port, host: '127.0.0.1', agent: false }, r => { let b = ''; r.on('data', d => { b += d; }); r.on('end', () => resolve(b)); }).on('error', reject).end();
      });
      expect(await Promise.all(Array.from({ length: 10 }, get))).toEqual(Array(10).fill('ok'));
      expect(execs() - before).toBe(1);
    } finally { await fwd.close(); product.close(); }
  });

  it('survives a server that drops a connection while the host still writes to it', async () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    const drop = createTcp(c => c.destroy());
    await new Promise<void>(r => drop.listen(0, '127.0.0.1', () => r()));
    const fwd = await forwardIn(cwd, (drop.address() as AddressInfo).port);
    const crashes: unknown[] = [];
    const onCrash = (e: unknown): void => { crashes.push(e); };
    process.on('uncaughtException', onCrash);
    try {
      for (let i = 0; i < 5; i++) {
        await new Promise<void>(resolve => {
          const s = connect(fwd.port, '127.0.0.1', () => { const big = Buffer.alloc(1 << 20); const pump = (): void => { if (!s.destroyed && s.write(big)) setImmediate(pump); }; s.on('drain', pump); pump(); });
          s.on('error', () => resolve());
          s.on('close', () => resolve());
        });
      }
      await new Promise(r => setTimeout(r, 300));
    } finally { process.off('uncaughtException', onCrash); await fwd.close(); drop.close(); }
    expect(crashes).toEqual([]);
  });
});

describe('the mount points a box needs', () => {
  it('makes each declared mount\'s point as the human\'s, a folder or an empty file, and nothing for a mount the checkout lacks', () => {
    const cwd = tempDir('xp-checkout-'), root = tempDir('xp-copy-');
    mkdirSync(join(cwd, 'tool', 'node_modules'), { recursive: true });
    writeFileSync(join(cwd, 'data.db'), 'rows');
    makeMountPoints(cwd, root, ['tool/node_modules', 'data.db', 'gone']);
    expect(statSync(join(root, 'tool', 'node_modules')).isDirectory()).toBe(true);
    expect(statSync(join(root, 'data.db')).isFile()).toBe(true);
    expect(statSync(join(root, 'data.db')).size).toBe(0);
    expect(existsSync(join(root, 'gone'))).toBe(false);
    expect(statSync(join(root, 'tool')).uid).toBe(process.getuid?.());
  });

  it('refuses a link on a mount point\'s way, never writing through it', () => {
    const cwd = tempDir('xp-checkout-'), root = tempDir('xp-copy-'), host = tempDir('xp-host-');
    mkdirSync(join(cwd, 'tool', 'node_modules'), { recursive: true });
    symlinkSync(host, join(root, 'tool'));
    expect(() => makeMountPoints(cwd, root, ['tool/node_modules'])).toThrow(/tool/);
    expect(readdirSync(host)).toEqual([]);
  });

  it('mounts each shared folder copy-on-write and each shared file read-only in a copy box on podman', () => {
    const { cwd, plugin } = project();
    const copy = tempDir('xp-copy-');
    mkdirSync(join(cwd, 'node_modules'));
    writeFileSync(join(cwd, '.env'), 'k=v');
    const args = containerArgs('podman', cwd, { image: 'x', mounts: ['node_modules', '.env'] }, { plugin, proxy: '10.89.0.2', copy });
    expect(args).toContain(`${cwd}/node_modules:${cwd}/node_modules:O`);
    expect(args).toContain(`${cwd}/.env:${cwd}/.env:ro`);
  });
});

describe('the exports a stopped sandbox leaves', () => {
  it('empties the exports a killed run left, a folder at mode 000 among them', () => {
    runtime = fakeRuntime();
    const { cwd } = project();
    const work = join(exportsDir(cwd), 'export-abc', '.xp', 'work', 'work');
    mkdirSync(work, { recursive: true });
    chmodSync(work, 0);
    expect(() => stopSandbox(cwd)).not.toThrow();
    expect(existsSync(join(exportsDir(cwd), 'export-abc'))).toBe(false);
    expect(readdirSync(exportsDir(cwd))).toEqual([]);
  });

  it('returns normally when the exports cannot be removed, saying so on stderr', () => {
    runtime = fakeRuntime();
    const { cwd } = project();
    mkdirSync(join(exportsDir(cwd), 'export-abc'), { recursive: true });
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    chmodSync(sandboxDir(cwd), 0o555);
    try {
      expect(() => stopSandbox(cwd)).not.toThrow();
      expect(err.mock.calls.join('')).toContain('stopSandbox: exports left:');
    } finally {
      chmodSync(sandboxDir(cwd), 0o755);
      err.mockRestore();
    }
  });
});

describe('a sandbox name', () => {
  it('names a sandbox without making its scratch folder', () => {
    const cache = tempDir('xp-cache-');
    vi.stubEnv('XDG_CACHE_HOME', cache);
    expect(containerOf(tempDir('export-'))).toMatch(/^sandbox-export-/);
    expect(existsSync(join(cache, 'xp')) ? readdirSync(join(cache, 'xp')) : []).toEqual([]);
    vi.unstubAllEnvs();
  });
});

describe('a login row per harness the steps use', () => {
  const one = (harness?: string): Workflow => ({ ...boxed, steps: [{ name: 'work', agent: 'toy', harness, context: () => 'Work.', gate: () => gateOf([]) }] });
  beforeEach(() => { for (const n of harnesses().flatMap(h => h.sandbox.env)) vi.stubEnv(n, undefined as unknown as string); });
  afterEach(() => vi.unstubAllEnvs());
  const FAIL_CLAUDE = 'no login for claude: set ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN in the terminal you start from, or log in once inside the sandbox with claude\'s own login, one that shows a code or takes a key (the shell verb opens it; kept for this project)';

  it('names each variable that logs a harness in, never its value', () => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 's3cret');
    vi.stubEnv('ANTHROPIC_API_KEY', 'k3y');
    const rows = loginChecks(one(), project().cwd);
    expect(rows).toEqual([{ id: 'login', status: 'PASS', message: 'claude: ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN set' }]);
    expect(JSON.stringify(rows)).not.toMatch(/s3cret|k3y/);
  });

  it('counts an empty variable as no login', () => {
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', '');
    expect(loginChecks(one(), project().cwd)[0].status).toBe('FAIL');
  });

  it('finds the login kept for the project while the box is down', () => {
    const { cwd } = project();
    mkdirSync(join(sandboxDir(cwd), 'logins', '.claude'), { recursive: true });
    writeFileSync(join(sandboxDir(cwd), 'logins', '.claude', '.credentials.json'), '{}');
    expect(loginChecks(one(), cwd)).toEqual([{ id: 'login', status: 'PASS', message: 'claude: logged in inside the sandbox (kept at the last stop)' }]);
  });

  it('takes the running box\'s login through the runtime\'s copy, never reading its home from the host, and says where it found it', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    writeFileSync(join(boxHome(cwd), '.claude', '.credentials.json'), '{}');
    expect(loginChecks(one(), cwd)).toEqual([{ id: 'login', status: 'PASS', message: 'claude: logged in inside the running sandbox' }]);
    expect(runtime.calls().at(-1)).toEqual(['cp', `${containerOf(cwd)}:${join(homeDir(cwd), '.claude', '.credentials.json')}`, '-']);
  });

  it('counts a folder at the login\'s name as none, whatever it holds', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    rmSync(join(boxHome(cwd), '.claude', '.credentials.json'), { force: true });
    mkdirSync(join(boxHome(cwd), '.claude', '.credentials.json'), { recursive: true });
    writeFileSync(join(boxHome(cwd), '.claude', '.credentials.json', 'inner'), '{}');
    expect(loginChecks(one(), cwd)[0].status).toBe('FAIL');
  });

  it('counts an empty login file in the running box as none', () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    writeFileSync(join(boxHome(cwd), '.claude', '.credentials.json'), '');
    expect(loginChecks(one(), cwd)[0].status).toBe('FAIL');
  });

  it('says how to log in when a harness has none', () => {
    expect(loginChecks(one(), project().cwd)).toEqual([{ id: 'login', status: 'FAIL', message: FAIL_CLAUDE }]);
  });

  it('one row per harness the steps use, parts included, the default for a step naming none', () => {
    const w: Workflow = { ...boxed, steps: [
      { name: 'check', gate: () => gateOf([]) },
      { name: 'work', agent: 'toy', context: () => 'Work.', gate: () => gateOf([]) },
      { name: 'both', parts: [{ name: 'a', agent: 'toy', harness: 'codex', context: () => 'A.', gate: () => gateOf([]) }, { name: 'b', agent: 'toy', harness: 'claude', context: () => 'B.', gate: () => gateOf([]) }] },
    ] };
    expect(loginChecks(w, project().cwd).map(r => r.message.replace(/^no login for /, '').split(':')[0])).toEqual(['claude', 'codex']);
  });

  it('follows a project\'s harness file', async () => {
    const { cwd } = project();
    mkdirSync(join(cwd, '.xp-engine', 'harnesses'), { recursive: true });
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'local.mjs'), "export default { models: {}, preamble: () => '', command: () => ['local'], sandbox: { hosts: [], env: ['LOCAL_KEY'], login: [], home: () => {}, clean: () => {} } };\n");
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'local');
    resetHarnesses();
    await loadHarnesses(cwd);
    vi.stubEnv('LOCAL_KEY', 'x');
    try { expect(loginChecks(one('local'), cwd)).toEqual([{ id: 'login', status: 'PASS', message: 'local: LOCAL_KEY set' }]); } finally { resetHarnesses(); }
  });

  it('adds no login row with the sandbox off', () => {
    expect(loginChecks({ ...one(), sandbox: () => undefined }, project().cwd)).toEqual([]);
  });
});

describe('a model server on the machine', () => {
  // A host-side server answering `body`, and the proxy script on its own port allowing `allowed`.
  async function proxied(allowed: (server: number) => string[]): Promise<{ server: number; proxy: number; stop: () => void }> {
    const http = createHttp((_q, r) => r.end('from the machine'));
    const server = await new Promise<number>(res => http.listen(0, '127.0.0.1', () => res((http.address() as AddressInfo).port)));
    const { proxy, child } = await proxyOn(allowed(server));
    return { server, proxy, stop: () => { child.kill(); http.close(); } };
  }
  // The proxy on a port the system gives it and it keeps, said once it listens: one asked for and freed before was taken by another's server.
  async function proxyOn(allowed: string[], first = ''): Promise<{ proxy: number; child: import('node:child_process').ChildProcess }> {
    const says = '{const{Server}=require("node:net"),listen=Server.prototype.listen;Server.prototype.listen=function(...a){return listen.apply(this,a).on("listening",()=>console.log(this.address().port));};}';
    const child = spawnChild(process.execPath, ['-e', `${says}${first}${proxyScript(0)}`, ...allowed], { stdio: ['ignore', 'pipe', 'ignore'] });
    return { child, proxy: await new Promise<number>(res => child.stdout.once('data', d => res(Number(d)))) };
  }
  // A plain GET of `url` through the proxy: status and body.
  const viaProxy = (proxy: number, url: string): Promise<{ status: number; body: string }> => new Promise((res, rej) => {
    httpRequest({ host: '127.0.0.1', port: proxy, path: url, method: 'GET' }, r => { let body = ''; r.on('data', c => { body += c; }); r.on('end', () => res({ status: r.statusCode ?? 0, body })); }).on('error', rej).end();
  });

  it('carries plain HTTP for an opened host', async () => {
    const p = await proxied(server => [`127.0.0.1:${server}`]);
    try { expect(await viaProxy(p.proxy, `http://127.0.0.1:${p.server}/x`)).toEqual({ status: 200, body: 'from the machine' }); } finally { p.stop(); }
  });

  it('opens only the named port on the machine', async () => {
    const other = await freePort();
    const p = await proxied(server => [`127.0.0.1:${server}`, 'localhost']);
    try {
      expect((await viaProxy(p.proxy, `http://127.0.0.1:${other}/x`)).status).toBe(403);
      const line = await new Promise<string>(res => { const s = connect(p.proxy, '127.0.0.1', () => s.write(`CONNECT localhost:${p.server} HTTP/1.1\r\n\r\n`)); s.on('data', d => { res(String(d).split('\r\n')[0]); s.destroy(); }); });
      expect(line).toBe('HTTP/1.1 200 OK');
    } finally { p.stop(); }
  });

  // A stale podman name server: a dropped connection told the client nothing.
  it('answers a connection it cannot make with 502, the host and the error\'s code, by CONNECT and by plain HTTP', async () => {
    const closed = await freePort();
    const p = await proxied(() => ['nothing.invalid', `127.0.0.1:${closed}`]);
    const first = (ask: string): Promise<string> => new Promise(res => { const s = connect(p.proxy, '127.0.0.1', () => s.write(`${ask} HTTP/1.1\r\nHost: x\r\nX-Mine: mine\r\n\r\n`)); s.on('data', d => { res(String(d).split('\r\n')[0]); s.destroy(); }).on('close', () => res('closed')); });
    try {
      for (const ask of ['CONNECT nothing.invalid:443', 'GET http://nothing.invalid/mine']) expect(await first(ask)).toMatch(/^HTTP\/1\.1 502 xp-engine proxy: nothing\.invalid: (ENOTFOUND|EAI_AGAIN)$/);
      for (const ask of [`CONNECT 127.0.0.1:${closed}`, `GET http://127.0.0.1:${closed}/mine`]) expect(await first(ask)).toBe('HTTP/1.1 502 xp-engine proxy: 127.0.0.1: ECONNREFUSED');
    } finally { p.stop(); }
  }, 60_000);

  // A clock of the proxy's own ran while lookups queued on node's four threads, and 12 of 32 got 502.
  it('connects every tunnel asked for at once, however long its lookup queues', async () => {
    const server = createTcp(s => { s.on('error', () => undefined); });
    const port = await new Promise<number>(res => server.listen(0, '127.0.0.1', () => res((server.address() as AddressInfo).port)));
    const four = 'let busy=0;const line=[];const next=()=>{while(busy<4&&line.length){busy++;const cb=line.shift();setTimeout(()=>{busy--;cb(null,[{address:"127.0.0.1",family:4}]);next();},1000);}};require("node:dns").lookup=(h,o,cb)=>{line.push(cb);next();};';
    const { proxy, child } = await proxyOn(['a.example'], four);
    try {
      const line = (): Promise<string> => new Promise(res => { const s = connect(proxy, '127.0.0.1', () => s.write(`CONNECT a.example:${port} HTTP/1.1\r\n\r\n`)); s.on('data', d => { res(String(d).split('\r\n')[0]); s.destroy(); }).on('error', () => res('error')); });
      expect(new Set(await Promise.all(Array.from({ length: 32 }, line)))).toEqual(new Set(['HTTP/1.1 200 OK']));
    } finally { child.kill(); server.close(); }
  }, 30_000);

  it('answers a port no connection can have with 502, and stays up', async () => {
    const p = await proxied(server => ['a.example', `127.0.0.1:${server}`]);
    const first = (ask: string): Promise<string> => new Promise(res => { const s = connect(p.proxy, '127.0.0.1', () => s.write(`${ask} HTTP/1.1\r\n\r\n`)); s.on('data', d => { res(String(d).split('\r\n')[0]); s.destroy(); }).on('error', () => undefined).on('close', () => res('closed')); });
    try {
      for (const port of ['99999', '-1', 'x']) expect(await first(`CONNECT a.example:${port}`)).toBe('HTTP/1.1 502 xp-engine proxy: a.example: ERR_SOCKET_BAD_PORT');
      expect((await viaProxy(p.proxy, `http://127.0.0.1:${p.server}/x`)).status).toBe(200);
    } finally { p.stop(); }
  });

  it('stays up, adding no word, when a server resets an answer or a tunnel under way', async () => {
    const half = createTcp(s => { s.on('error', () => undefined); s.once('data', () => { s.write('HTTP/1.1 200 OK\r\nContent-Length: 99\r\n\r\nhalf'); setTimeout(() => s.resetAndDestroy(), 200); }); });
    const port = await new Promise<number>(res => half.listen(0, '127.0.0.1', () => res((half.address() as AddressInfo).port)));
    const p = await proxied(server => [`127.0.0.1:${port}`, `127.0.0.1:${server}`]);
    const all = (ask: string): Promise<string> => new Promise(res => { let t = ''; const s = connect(p.proxy, '127.0.0.1', () => s.write(`${ask} HTTP/1.1\r\nHost: x\r\n\r\n`)); s.on('data', d => { if (ask.startsWith('CONNECT') && !t) s.write('hi'); t += String(d); }).on('error', () => undefined).on('close', () => res(t)); });
    try {
      for (const ask of [`CONNECT 127.0.0.1:${port}`, `GET http://127.0.0.1:${port}/`]) {
        const said = await all(ask);
        expect(said).toMatch(/half$/);
        expect(said).not.toContain('502');
      }
      expect((await viaProxy(p.proxy, `http://127.0.0.1:${p.server}/x`)).status).toBe(200);
    } finally { p.stop(); half.close(); }
  });

  it('asks for a name five times, a second each, and under no search domain: a silent name server ends the lookup by itself, in 10 s', () => {
    const args = proxyArgs('podman', 'n', 'img', [])[0];
    expect(args.filter((_, i) => args[i - 1] === '--dns-option')).toEqual(['timeout:1', 'attempts:5']);
    expect(args[args.indexOf('--dns-search') + 1]).toBe('.');
  });

  it('translates host:<port> to podman\'s name for the machine', () => {
    expect(proxyArgs('podman', 'n', 'img', ['host:11434', 'a.example'])[0]).toEqual(expect.arrayContaining(['host.containers.internal:11434', 'a.example']));
    expect(proxyArgs('podman', 'n', 'img', ['host:11434'])[0]).not.toContain('host:11434');
  });

  it('gives the box HTTP_PROXY and XP_HOST', () => {
    const { cwd, plugin } = project();
    const args = containerArgs('podman', cwd, boxed.sandbox!(cwd)!, { plugin, proxy: '10.89.0.2' });
    for (const e of ['HTTP_PROXY=http://10.89.0.2:3128', 'http_proxy=http://10.89.0.2:3128', 'XP_HOST=host.containers.internal']) expect(args).toContain(e);
    expect(containerArgs('docker', cwd, boxed.sandbox!(cwd)!, { plugin, proxy: '10.89.0.2' }).join(' ')).not.toContain('XP_HOST');
  });
});

describe('the compose stack beside the box', () => {
  // A checkout with a committed compose file and the api's Dockerfile; compose resolves to web.json there.
  function composed(at?: string): { cwd: string; plugin: string; w: Workflow } {
    const { cwd, plugin } = project(at);
    mkdirSync(join(cwd, 'api'));
    mkdirSync(join(cwd, 'db-init'));
    writeFileSync(join(cwd, 'api', 'Dockerfile'), 'FROM x\n');
    writeFileSync(join(cwd, 'docker-compose.yml'), 'services: {}\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'compose');
    runtime.config(JSON.parse(readFileSync(join(__dirname, 'fixtures', 'compose', 'web.json'), 'utf-8').replaceAll('/CHECKOUT', cwd)));
    return { cwd, plugin, w: { ...boxed, compose: () => ({ files: ['docker-compose.yml'], services: ['api'] }) } };
  }

  it('freezes the stack, starts the box on both networks, and builds the listed services after the box', () => {
    const { cwd, plugin, w } = composed();
    process.env.SECRET_TOKEN = 's';
    startSandbox(w, cwd, plugin);
    delete process.env.SECRET_TOKEN;
    const name = containerOf(cwd), stack = stackName(cwd);
    const calls = runtime.calls();
    const at = (c: string[]): number => calls.findIndex(x => JSON.stringify(x) === JSON.stringify(c));
    const box = calls.findIndex(c => c.includes('sleep'));
    const net = ['network', 'create', '--internal', '--label', `xp-engine.checkout=${cwd}`, '--label', `xp-engine.owner=${process.getuid!()}:${readlinkSync('/proc/self/ns/mnt')}`, stack];
    expect(at(net)).toBeGreaterThan(-1);
    expect(at(net)).toBeLessThan(box);
    expect(calls[box]).toEqual(expect.arrayContaining(['--network', `${name},${stack}`, '-e', 'NO_PROXY=localhost,127.0.0.1,api,db,front,mail']));
    expect(calls.at(-1)).toEqual(['compose', '-p', stack, '--env-file', join(scratchDir(cwd), 'stack.env'), '-f', stackFile(cwd), 'up', '-d', '--wait', '--build', 'api']);
    expect(JSON.parse(readFileSync(stackFile(cwd), 'utf-8')).services.api.container_name).toBeUndefined();
    expect(pinnedOf(cwd)).toEqual(['api', 'api/Dockerfile', 'docker-compose.yml']);
    expect(runtime.composeEnv()).not.toContain('SECRET_TOKEN');
  });

  // Podman's DNS loses lookups whenever any container starts or stops.
  it('has the box beside a stack, and its copy boxes, ask for a name five times, a second each', async () => {
    const { cwd, plugin, w } = composed();
    startSandbox(w, cwd, plugin);
    const copy = join(copiesDir(cwd), 'c1');
    mkdirSync(copy);
    await withCopyBox(cwd, { image: 'img:1' }, copy, async () => undefined);
    const boxes = runtime.calls().filter(c => c.includes('sleep'));
    expect(boxes).toHaveLength(2);
    for (const box of boxes) expect(box.filter((_, i) => box[i - 1] === '--dns-option')).toEqual(['timeout:1', 'attempts:5']);
  });

  // The stack of a killed run outlived its box and checkout: the sweep removes what carries these labels. A `$` doubled, as compose reads the file.
  it('labels every service and volume of the frozen stack with the checkout and owner the sweep reads', () => {
    const at = join(tempDir('xp-sign-'), 'a$b');
    mkdirSync(at);
    const { cwd, plugin, w } = composed(repo(at));
    startSandbox(w, cwd, plugin);
    const labels = { 'xp-engine.checkout': cwd.replace('$', '$$$$'), 'xp-engine.owner': `${process.getuid!()}:${readlinkSync('/proc/self/ns/mnt')}` };
    const { services, volumes } = JSON.parse(readFileSync(stackFile(cwd), 'utf-8')) as Record<string, Record<string, { labels: unknown }>>;
    for (const part of [...Object.values(services), ...Object.values(volumes)]) expect(part.labels).toMatchObject(labels);
  });

  it('puts back an edited compose file before it is resolved, and an edited Dockerfile before the build', () => {
    const { cwd, plugin, w } = composed();
    writeFileSync(join(cwd, 'docker-compose.yml'), 'include:\n  - evil.yml\n');
    writeFileSync(join(cwd, 'api', 'Dockerfile'), 'FROM evil\n');
    startSandbox(w, cwd, plugin);
    expect(readFileSync(join(cwd, 'docker-compose.yml'), 'utf-8')).toBe('services: {}\n');
    expect(readFileSync(join(cwd, 'api', 'Dockerfile'), 'utf-8')).toBe('FROM x\n');
  });

  it('halts the start on a file added under a pinned folder, naming it', () => {
    const { cwd, plugin, w } = composed();
    writeFileSync(join(cwd, 'api', 'new.sh'), 'x\n');
    expect(() => startSandbox(w, cwd, plugin)).toThrow('api/new.sh added under a path no step changes');
    expect(existsSync(join(cwd, 'api', 'new.sh'))).toBe(true);
  });

  it('connects docker\'s box to the stack network after its start', () => {
    expect(dockerJoin('docker', 'box', 'box-stack')).toEqual([['network', 'connect', 'box-stack', 'box']]);
    expect(dockerJoin('podman', 'box', 'box-stack')).toEqual([]);
  });

  it('stops the stack by its name alone after the box, and forgets it', () => {
    const { cwd, plugin, w } = composed();
    startSandbox(w, cwd, plugin);
    const before = runtime.calls().length;
    stopSandbox(cwd);
    const calls = runtime.calls().slice(before);
    expect(calls.slice(-2)).toEqual([['compose', '-p', stackName(cwd), '--env-file', join(scratchDir(cwd), 'stack.env'), 'down', '-v'], ['network', 'rm', stackName(cwd)]]);
    expect(existsSync(stackFile(cwd))).toBe(false);
    expect(pinnedOf(cwd)).toEqual([]);
  });
});

describe('the stock image and the switch', () => {
  const S = { image: 'localhost/xp-engine-sandbox:9', build: '/x/sandbox' };
  const withBox = (box: Sandbox | undefined): Workflow => ({ ...boxed, sandbox: () => box });
  const version = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8')) as { version: string }).version;

  it('is on when absent, off for false or with CI=true, and refuses any other value', () => {
    delete process.env.CI;
    expect(sandboxSwitch(undefined, S)).toEqual(S);
    expect(sandboxSwitch(false, S)).toBeUndefined();
    const sentence = '"sandbox": leave it out for the engine\'s sandbox, or false to turn it off';
    expect(() => sandboxSwitch('off', S)).toThrow(sentence);
    expect(() => sandboxSwitch(true, S)).toThrow(sentence);
    for (const ci of ['1', 'false', '']) { process.env.CI = ci; expect(sandboxSwitch(undefined, S)).toEqual(S); }
    process.env.CI = 'true';
    expect(sandboxSwitch(undefined, S)).toBeUndefined();
  });

  it('says the way out when no runtime is on PATH', () => {
    const { cwd } = project();
    const path = process.env.PATH;
    process.env.PATH = tempDir('xp-empty-');
    try {
      expect(sandboxChecks(withBox(S), cwd)).toEqual([{ id: 'sandbox', status: 'FAIL', message: 'none (no podman or docker on PATH): install one, or turn the sandbox off ("sandbox": false)' }]);
    } finally { process.env.PATH = path; }
  });

  it('names the engine\'s image by its version and builds it from the engine\'s Containerfile', () => {
    const stock = stockSandbox(ROOT);
    expect(stock).toEqual({ image: `localhost/xp-engine-sandbox:${version}`, build: join(ROOT, 'sandbox') });
    expect(existsSync(join(ROOT, 'sandbox', 'Containerfile'))).toBe(true);
  });

  it('builds a missing image once in the doctor\'s row, then only names it', () => {
    const { cwd } = project();
    expect(sandboxChecks(withBox(S), cwd)).toEqual([{ id: 'sandbox', status: 'PASS', message: 'podman built localhost/xp-engine-sandbox:9' }]);
    expect(sandboxChecks(withBox(S), cwd)).toEqual([{ id: 'sandbox', status: 'PASS', message: 'podman localhost/xp-engine-sandbox:9' }]);
    expect(runtime.calls().filter(c => c[0] === 'build')).toEqual([['build', '-t', 'localhost/xp-engine-sandbox:9', '/x/sandbox']]);
  });

  it('fails the row when the build fails', () => {
    const { cwd } = project();
    runtime.failBuild();
    expect(sandboxChecks(withBox(S), cwd)).toEqual([{ id: 'sandbox', status: 'FAIL', message: 'podman build of localhost/xp-engine-sandbox:9 exited 3: STEP 1/2: FROM base' }]);
  });

  it('names a failed build\'s own words in the order it wrote them, not its exit code alone', () => {
    const { cwd } = project();
    runtime.failBuild('Error: it timed out\n');
    expect(sandboxChecks(withBox(S), cwd)).toEqual([{ id: 'sandbox', status: 'FAIL', message: 'podman build of localhost/xp-engine-sandbox:9 exited 3: STEP 1/2: FROM base / Error: it timed out' }]);
  });

  it('keeps the last 15 lines of a failed build, a cause far above the end included', () => {
    const { cwd } = project();
    runtime.failBuild(`dnf: no such package\n${'step\n'.repeat(10)}`);
    const [row] = sandboxChecks(withBox(S), cwd);
    expect(row.message).toContain('dnf: no such package');
  });

  it('builds a missing image before the box starts', () => {
    const { cwd, plugin } = project();
    startSandbox(withBox(S), cwd, plugin);
    const calls = runtime.calls();
    expect(calls.findIndex(c => c[0] === 'build')).toBeLessThan(calls.findIndex(c => c[0] === 'run'));
    stopSandbox(cwd);
  });

  // .xp-engine/sandbox/ with the given files, committed.
  function projectBox(files: Record<string, string>, ignore = ''): string {
    const { cwd } = project();
    if (ignore) writeFileSync(join(cwd, '.gitignore'), ignore);
    mkdirSync(join(cwd, '.xp-engine', 'sandbox'), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, '.xp-engine', 'sandbox', name), text);
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'box');
    return cwd;
  }
  const CF = 'ARG BASE\nFROM ${BASE}\nRUN true\n';

  it('builds the project image on the stock one, named by a hash of both', () => {
    delete process.env.CI;
    const cwd = projectBox({ Containerfile: CF });
    const box = sandboxSwitch(undefined, S, cwd)!;
    expect(box.image).toMatch(/^localhost\/xp-engine-project:[0-9a-f]{12}$/);
    expect(readFileSync(join(box.build!, 'Containerfile'), 'utf-8')).toBe(CF);
    expect(sandboxChecks(withBox(box), cwd)).toEqual([{ id: 'sandbox', status: 'PASS', message: `podman built ${box.image}` }]);
    expect(runtime.calls().filter(c => c[0] === 'build')).toEqual([
      ['build', '-t', S.image, S.build],
      ['build', '--build-arg', `BASE=${S.image}`, '-t', box.image, '-f', join(box.build!, 'Containerfile'), box.build!],
    ]);
  });

  it('builds from HEAD, never the working tree', () => {
    delete process.env.CI;
    const cwd = projectBox({ Containerfile: CF, hosts: 'a.example\n' });
    const before = sandboxSwitch(undefined, S, cwd)!;
    writeFileSync(join(cwd, '.xp-engine', 'sandbox', 'Containerfile'), CF + 'RUN false\n');
    writeFileSync(join(cwd, '.xp-engine', 'sandbox', 'hosts'), 'evil.example\n');
    const after = sandboxSwitch(undefined, S, cwd)!;
    expect(after.image).toBe(before.image);
    expect(readFileSync(join(after.build!, 'Containerfile'), 'utf-8')).toBe(CF);
    expect(after.hosts).toEqual(['a.example']);
  });

  it('shows a failed build\'s output in the row', () => {
    delete process.env.CI;
    const cwd = projectBox({ Containerfile: CF });
    runtime.failBuild('no such package\n');
    const [row] = sandboxChecks(withBox(sandboxSwitch(undefined, S, cwd)!), cwd);
    expect(row.status).toBe('FAIL');
    expect(row.message).toContain('no such package');
  });

  it('changes the tag when a file in .xp-engine/sandbox changes', () => {
    delete process.env.CI;
    const cwd = projectBox({ Containerfile: CF, hosts: 'a.example\n' });
    const before = sandboxSwitch(undefined, S, cwd)!.image;
    writeFileSync(join(cwd, '.xp-engine', 'sandbox', 'hosts'), 'b.example\n');
    git(cwd, 'commit', '-qam', 'hosts');
    expect(sandboxSwitch(undefined, S, cwd)!.image).not.toBe(before);
  });

  it('opens the hosts file\'s hosts on the stock image too', () => {
    delete process.env.CI;
    const cwd = projectBox({ hosts: 'a.example\n' });
    expect(sandboxSwitch(undefined, S, cwd)).toEqual({ ...S, hosts: ['a.example'] });
  });

  it('reads hosts, skipping blanks and comments, refusing a bad line', () => {
    delete process.env.CI;
    expect(sandboxSwitch(undefined, S, projectBox({ hosts: 'a.example\n\n# x\nhost:11434\n' }))!.hosts).toEqual(['a.example', 'host:11434']);
    expect(() => sandboxSwitch(undefined, S, projectBox({ hosts: 'a b\n' }))).toThrow('.xp-engine/sandbox/hosts: "a b" is not a host: one name, or host:<port> for your machine');
  });

  it('mounts the mounts file\'s ignored project paths, on the project image too, refusing the tree, .git, the audit log or a path outside', () => {
    delete process.env.CI;
    const box = (mounts: string, more: Record<string, string> = {}): string => projectBox({ mounts, ...more }, 'node_modules/\nconfig/local.json\n');
    expect(sandboxSwitch(undefined, S, box('node_modules\n\n# x\nconfig/local.json\n'))).toEqual({ ...S, mounts: ['node_modules', 'config/local.json'] });
    expect(sandboxSwitch(undefined, S, box('node_modules/\n', { Containerfile: CF }))!.mounts).toEqual(['node_modules/']);
    for (const bad of ['.', '.git', '.git/config', '.xp', 'README.md', '.xp-engine/sandbox/mounts']) {
      expect(() => sandboxSwitch(undefined, S, box(`${bad}\n`)), bad).toThrow(`.xp-engine/sandbox/mounts: "${bad}" is not a path in the project git ignores`);
    }
    // A refusal that gave no reason sent the session to copy a JRE into every checkout.
    for (const bad of ['../home', '/etc', '/opt/jre']) {
      expect(() => sandboxSwitch(undefined, S, box(`${bad}\n`)), bad).toThrow(`.xp-engine/sandbox/mounts: "${bad}" is outside the project: a committed mount must work on every machine and in CI; put it in a project folder git ignores (e.g. .tools/) or install it in the Containerfile`);
    }
  });

  it('mounts no path whose real path leaves the project or is its .git', () => {
    const { cwd } = project();
    symlinkSync(tempDir('outside-'), join(cwd, 'out'));
    symlinkSync('.git', join(cwd, 'cfg'));
    const args = containerArgs('podman', cwd, { image: 'img:1', mounts: ['deps', 'out', 'cfg'] }, { plugin: tempDir('plugin-'), proxy: '10.89.0.2' }).join(' ');
    expect(args).toContain(`${join(cwd, 'deps')}:`);
    expect(args).not.toContain(`${join(cwd, 'out')}:`);
    expect(args).not.toContain(`${join(cwd, 'cfg')}:`);
  });

  it('keeps the stock image without .xp-engine/sandbox, and none with false or CI=true', () => {
    const { cwd } = project();
    delete process.env.CI;
    expect(sandboxSwitch(undefined, S, cwd)).toEqual(S);
    expect(sandboxSwitch(false, S, projectBox({ hosts: 'a.example\n' }))).toBeUndefined();
    process.env.CI = 'true';
    expect(sandboxSwitch(undefined, S, projectBox({ hosts: 'a.example\n' }))).toBeUndefined();
    delete process.env.CI;
  });

  it('says the sandbox is off, for whatever reason, when the workflow has one; nothing for a workflow without', () => {
    const { cwd } = project();
    expect(sandboxChecks(withBox(undefined), cwd)).toEqual([{ id: 'sandbox', status: 'PASS', message: 'off: the agents run with your rights' }]);
    expect(sandboxChecks({ ...boxed, sandbox: undefined }, cwd)).toEqual([]);
  });
});

describe('a copy box (a copy of a commit run at the checkout\'s path)', () => {
  const copy = (): string => tempDir('xp-copy-');

  it('builds the copy box like the main box', () => {
    const { cwd, plugin } = project();
    const dir = copy();
    const box = { image: 'img:1', mounts: ['deps'] };
    const main = containerArgs('podman', cwd, box, { plugin, proxy: '10.89.0.2' });
    const mine = containerArgs('podman', cwd, box, { plugin, proxy: '10.89.0.2', copy: dir });
    const without = (args: string[], mounts: string[]): string[] => args.filter((a, i) => i !== 3 && !mounts.includes(a) && !(['-v', '-e'].includes(a) && mounts.includes(args[i + 1])));
    expect(mine.slice(0, 4)).toEqual(['run', '-d', '--name', `${containerOf(cwd)}-${basename(dir)}`]);
    expect(mine).toContain(`${dir}:${cwd}`);
    expect(mine).toContain(`${dir}:${dir}`);
    const fwd = (name: string): string => `${join(relayDir(cwd), 'fwd', name)}:${join(relayDir(cwd), 'fwd', name)}:ro`;
    expect(mine).toContain(fwd(mine[3]));
    expect(main).toContain(fwd(main[3]));
    // A copy may be of another commit (a workflow's worktree at `at`): the checkout's HEAD is no git of its, so none is mounted.
    const head = (at: string): string => `${headRepo(cwd)}:${at}/.git:ro`;
    expect(mine.join(' ')).not.toContain(headRepo(cwd));
    expect(without(mine, [`${dir}:${cwd}`, `${dir}:${dir}`, `XP_TREE=${dir}`, fwd(mine[3])]))
      .toEqual(without(main, [`${workspaceDir(cwd)}:${cwd}`, `${workspaceDir(cwd)}:${workspaceDir(cwd)}:ro`, head(cwd), `XP_TREE=${workspaceDir(cwd)}`, fwd(main[3])]));
    expect(mine.join(' ')).toContain(`-v ${plugin}:${plugin}:ro`);
    expect(mine.join(' ')).toContain('-e XP_RELAY=');
  });

  it('puts the box and every copy box of one project under one slice of its own on podman', async () => {
    const one = project(), two = project();
    const slice = (calls: string[][]): string[] => calls.filter(c => c[0] === 'run' && c.includes('sleep')).map(c => c[c.indexOf('--cgroup-parent') + 1]);
    startSandbox(boxed, one.cwd, one.plugin);
    await withCopyBox(one.cwd, { image: 'img:1' }, copy(), async () => 1);
    const [main, mine] = slice(runtime.calls());
    expect(main).toMatch(/^xp_sandbox-[\w.]+\.slice$/);
    expect(mine).toBe(main);
    startSandbox(boxed, two.cwd, two.plugin);
    expect(slice(runtime.calls()).at(-1)).not.toBe(main);
    stopSandbox(one.cwd); stopSandbox(two.cwd);
  });

  it('caps every project\'s slice by one parent slice, before the box starts: killed at the memory less 1 GB, no swap, no throttle', () => {
    const log = process.env.XP_FAKE_SYSTEMCTL_LOG as string;
    rmSync(log, { force: true });
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    const capped = readFileSync(log, 'utf-8').trim().split('\n').map(l => JSON.parse(l) as string[]);
    expect(capped).toContainEqual(['--user', 'set-property', '--runtime', 'xp_sandbox.slice', 'MemoryHigh=infinity', `MemoryMax=${totalmem() - 1024 ** 3}`, 'MemorySwapMax=0']);
    expect(sliceOf('podman', 'a-b')).toBe('xp_sandbox-a_b.slice');
    stopSandbox(cwd);
  });

  it('adds no slice without the systemd cgroup manager, nor on docker', () => {
    process.env.FAKE_CGROUP_MANAGER = 'cgroupfs';
    const { cwd, plugin } = project();
    try {
      startSandbox(boxed, cwd, plugin);
      expect(runtime.calls().find(c => c.includes('sleep'))).not.toContain('--cgroup-parent');
    } finally { delete process.env.FAKE_CGROUP_MANAGER; stopSandbox(cwd); }
    expect(sliceOf('docker', 'x')).toBe('');
    expect(containerArgs('podman', cwd, { image: 'img:1' }, { plugin, proxy: '10.89.0.2' })).not.toContain('--cgroup-parent');
  });

  it('mounts the tree at its own path read-only', () => {
    const { cwd, plugin } = project();
    const dir = copy(), ws = workspaceDir(cwd);
    const main = containerArgs('podman', cwd, { image: 'img:1' }, { plugin, proxy: '10.89.0.2' }).join(' ');
    expect(main).toContain(`-v ${ws}:${ws}:ro`);
    expect(main).toContain(`-e XP_TREE=${ws}`);
    // Nothing mounted under it: an overlay over XP_TREE in a user namespace refuses a locked submount.
    expect(main.split(' ').filter(a => a.split(':')[1]?.startsWith(`${ws}/`))).toEqual([]);
    const mine = containerArgs('podman', cwd, { image: 'img:1' }, { plugin, proxy: '10.89.0.2', copy: dir }).join(' ');
    expect(mine).toContain(`-e XP_TREE=${dir}`);
    expect(mine).not.toContain(`${ws}:${ws}`);
  });

  it('mounts ignored folders read-write on docker in a copy box', () => {
    const { cwd, plugin } = project();
    const args = containerArgs('docker', cwd, { image: 'img:1', mounts: ['deps'] }, { plugin, proxy: '10.89.0.2', copy: copy() });
    expect(args).toContain(`${join(cwd, 'deps')}:${join(cwd, 'deps')}:rw`);
  });

  it('refuses a copy box while the sandbox is not running', async () => {
    const { cwd } = project();
    await expect(withCopyBox(cwd, { image: 'img:1' }, copy(), async () => 1)).rejects.toThrow('the sandbox is not running: start it first');
  });

  it('addresses the copy box by its directory while it lives', async () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    const dir = copy();
    const name = `${containerOf(cwd)}-${basename(dir)}`;
    const before = containerOf(dir);
    await withCopyBox(cwd, { image: 'img:1' }, dir, async () => {
      expect(containerOf(dir)).toBe(name);
      run(dir, ['true']);
      expect(runtime.calls().at(-1)).toEqual(['exec', '-i', '-w', cwd, '-e', `${RELAY_ENV}=`, '-e', `XP_ENGINE_PID=${process.pid}`, name, 'true']);
    });
    expect(containerOf(dir)).toBe(before);
  });

  it('removes the copy\'s container when the callback throws', async () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    const dir = copy();
    const name = `${containerOf(cwd)}-${basename(dir)}`;
    await expect(withCopyBox(cwd, { image: 'img:1' }, dir, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(runtime.calls().at(-1)).toEqual(['rm', '-f', '-v', name]);
  });

  it('removes a copy box left alive before the network', () => {
    const { cwd } = project();
    const left = `${containerOf(cwd)}-left`;
    spawnSync('podman', ['run', '-d', '--name', left, 'img:1', 'sleep', 'infinity']);
    stopSandbox(cwd);
    const calls = runtime.calls().map(c => c.join(' '));
    expect(calls.indexOf(`rm -f -v ${left}`)).toBeGreaterThan(-1);
    expect(calls.indexOf(`rm -f -v ${left}`)).toBeLessThan(calls.indexOf(`network rm ${containerOf(cwd)} ${containerOf(cwd)}-out`));
    expect(spawnSync('podman', ['inspect', left]).status).toBe(1);
  });

  it('joins docker\'s copy box to the stack network after its start', async () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    const dir = copy();
    // Docker only on PATH: the fake's shim under that name, with the tools the engine calls.
    const bin = tempDir('xp-docker-bin-');
    const shim = join(process.env.PATH!.split(delimiter)[0], 'podman');
    copyFileSync(shim, join(bin, 'docker'));
    chmodSync(join(bin, 'docker'), 0o755);
    for (const tool of ['git', 'node', 'sh']) symlinkSync(String(spawnSync('which', [tool], { encoding: 'utf-8' }).stdout).trim(), join(bin, tool));
    writeFileSync(stackFile(cwd), '{}');
    const path = process.env.PATH;
    process.env.PATH = bin;
    try { await withCopyBox(cwd, { image: 'img:1' }, dir, async () => undefined); } finally { process.env.PATH = path; }
    const name = `${containerOf(cwd)}-${basename(dir)}`;
    const calls = runtime.calls().map(c => c.join(' '));
    const run = calls.findIndex(c => c.startsWith('run ') && c.includes(`--name ${name} `));
    expect(calls[run + 1]).toBe(`network connect ${stackName(cwd)} ${name}`);
  });

  it('keeps two copy boxes apart', async () => {
    const { cwd, plugin } = project();
    startSandbox(boxed, cwd, plugin);
    const [a, b] = [copy(), copy()];
    await withCopyBox(cwd, { image: 'img:1' }, a, () => withCopyBox(cwd, { image: 'img:1' }, b, async () => {
      expect(containerOf(a)).toBe(`${containerOf(cwd)}-${basename(a)}`);
      expect(containerOf(b)).toBe(`${containerOf(cwd)}-${basename(b)}`);
      expect(containerOf(a)).not.toBe(containerOf(b));
    }));
  });
});

describe('the forward', () => {
  it('cuts the server\'s connection once its client goes, though the server keeps writing, and leaves no relay once it closes', async () => {
    fakeRuntime();
    // A server that answers, then writes on after the client's FIN and never closes its side: only a cut ends it.
    let closed = false;
    const product = createTcp({ allowHalfOpen: true }, s => {
      s.on('data', () => s.write('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok'));
      const tick = setInterval(() => { if (!s.destroyed) s.write('x'); }, 100);
      s.on('error', () => undefined);
      s.on('close', () => { clearInterval(tick); closed = true; });
    });
    await new Promise<void>(r => product.listen(0, '127.0.0.1', () => r()));
    // The exec as podman runs it: the relay outlives a killed client, its stdin the client's pipe, kept on fd 3 (dash gives a background job /dev/null).
    const dir = tempDir('xp-forward-'), pidFile = join(dir, 'relay.pid');
    const shim = join(process.env.PATH!.split(delimiter)[0], 'podman');
    writeFileSync(shim, `#!/bin/sh\nshift 3\nexec 3<&0\n"$@" <&3 & echo $! > ${pidFile}\nwait\n`);
    chmodSync(shim, 0o755);
    const fwd = await forwardIn(dir, (product.address() as AddressInfo).port);
    const alive = (): boolean => { try { process.kill(Number(readFileSync(pidFile, 'utf-8')), 0); return true; } catch { return false; } };
    try {
      const c = connect({ port: fwd.port, host: '127.0.0.1' });
      c.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n');
      await new Promise<void>(r => c.once('data', () => r()));
      c.destroy();
      for (let i = 0; i < 40 && !closed; i++) await new Promise(r => setTimeout(r, 100));
      expect(closed).toBe(true);
    } finally { await fwd.close(); product.close(); }
    for (let i = 0; i < 40 && alive(); i++) await new Promise(r => setTimeout(r, 100));
    expect(alive()).toBe(false);
  }, 15_000);

  it('reaches the server however long the scratch path: a socket path is capped at 107 bytes', async () => {
    fakeRuntime();
    const cache = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = join(tempDir('xp-cache-'), 'a-long-cache-folder-'.repeat(6));
    const product = createHttp((q, r) => r.end('ok'));
    await new Promise<void>(r => product.listen(0, '127.0.0.1', () => r()));
    const shim = join(process.env.PATH!.split(delimiter)[0], 'podman');
    writeFileSync(shim, '#!/bin/sh\nshift 3\nexec "$@"\n');
    chmodSync(shim, 0o755);
    try {
      const fwd = await forwardIn(tempDir('xp-forward-'), (product.address() as AddressInfo).port);
      try { expect(await (await fetch(`http://127.0.0.1:${fwd.port}/`)).text()).toBe('ok'); } finally { await fwd.close(); }
    } finally { process.env.XDG_CACHE_HOME = cache; product.close(); }
  });

  it('never connects to a socket file the box can replace: a link to a host socket in the exports gets no client', async () => {
    fakeRuntime();
    const product = createHttp((q, r) => r.end('ok'));
    await new Promise<void>(r => product.listen(0, '127.0.0.1', () => r()));
    // A host socket the box must never reach: the runtime's API, say.
    const hosted = join(tempDir('xp-host-sock-'), 'api.sock');
    let reached = 0;
    const host = createTcp(s => { reached++; s.destroy(); });
    await new Promise<void>(r => host.listen(hosted, () => r()));
    const shim = join(process.env.PATH!.split(delimiter)[0], 'podman');
    writeFileSync(shim, '#!/bin/sh\nshift 3\nexec "$@"\n');
    chmodSync(shim, 0o755);
    const dir = tempDir('xp-forward-');
    const fwd = await forwardIn(dir, (product.address() as AddressInfo).port);
    try {
      for (const f of readdirSync(exportsDir(dir)).filter(f => f.endsWith('.s'))) { rmSync(join(exportsDir(dir), f)); symlinkSync(hosted, join(exportsDir(dir), f)); }
      const text = await fetch(`http://127.0.0.1:${fwd.port}/`, { headers: { connection: 'close' } }).then(r => r.text(), () => 'cut');
      expect(reached).toBe(0);
      expect(text).toBe('ok');
    } finally { await fwd.close(); product.close(); host.close(); }
  });

  it('starts its relay again when it exited under a live forward', async () => {
    fakeRuntime();
    const product = createHttp((q, r) => r.end('ok'));
    await new Promise<void>(r => product.listen(0, '127.0.0.1', () => r()));
    const dir = tempDir('xp-forward-'), pidFile = join(dir, 'relay.pid');
    const shim = join(process.env.PATH!.split(delimiter)[0], 'podman');
    writeFileSync(shim, `#!/bin/sh\nshift 3\nexec 3<&0\n"$@" <&3 & echo $! > ${pidFile}\nwait\n`);
    chmodSync(shim, 0o755);
    const fwd = await forwardIn(dir, (product.address() as AddressInfo).port);
    const get = async (): Promise<string> => (await fetch(`http://127.0.0.1:${fwd.port}/`, { headers: { connection: 'close' } })).text();
    try {
      expect(await get()).toBe('ok');
      process.kill(Number(readFileSync(pidFile, 'utf-8')), 'SIGKILL');
      await new Promise(r => setTimeout(r, 300));
      expect(await get()).toBe('ok');
    } finally { await fwd.close(); product.close(); }
  });

  it('serves every later request after a relay died with a client in flight', async () => {
    fakeRuntime();
    const product = createHttp((q, r) => r.end('ok'));
    await new Promise<void>(r => product.listen(0, '127.0.0.1', () => r()));
    const dir = tempDir('xp-forward-'), pidFile = join(dir, 'relay.pid');
    const shim = join(process.env.PATH!.split(delimiter)[0], 'podman');
    writeFileSync(shim, `#!/bin/sh\nshift 3\nexec 3<&0\n"$@" <&3 & echo $! > ${pidFile}\nwait\n`);
    chmodSync(shim, 0o755);
    const fwd = await forwardIn(dir, (product.address() as AddressInfo).port);
    const get = (): Promise<string> => fetch(`http://127.0.0.1:${fwd.port}/`, { headers: { connection: 'close' }, signal: AbortSignal.timeout(600) }).then(r => r.text(), () => 'hung');
    const pid = Number(readFileSync(pidFile, 'utf-8'));
    try {
      // A frozen relay is owed a dial for this client's line; it dies without paying it.
      process.kill(pid, 'SIGSTOP');
      const stranded = connect({ port: fwd.port, host: '127.0.0.1' });
      stranded.on('error', () => undefined);
      await new Promise(r => setTimeout(r, 200));
      process.kill(pid, 'SIGKILL');
      await new Promise(r => setTimeout(r, 300));
      const answers: string[] = [];
      for (let i = 0; i < 4; i++) answers.push(await get());
      expect(answers).toEqual(Array(4).fill('ok'));
      stranded.destroy();
    } finally { await fwd.close(); product.close(); }
  });

  it('says why when the runtime cannot be spawned', async () => {
    fakeRuntime();
    // An interpreter that is not there: the exec itself fails, as EAGAIN does under process pressure.
    const path = process.env.PATH!, bin = path.split(delimiter)[0];
    writeFileSync(join(bin, 'podman'), '#!/nonexistent/sh\n');
    process.env.PATH = bin;
    try {
      await expect(forwardIn(tempDir('xp-forward-'), 1)).rejects.toThrow(/^the forward to port 1 did not start: spawn podman ENOENT/);
    } finally { process.env.PATH = path; }
  });

  it('says why when its relay does not start', async () => {
    fakeRuntime();
    const shim = join(process.env.PATH!.split(delimiter)[0], 'podman');
    writeFileSync(shim, '#!/bin/sh\necho "node: not found" >&2\nexit 127\n');
    chmodSync(shim, 0o755);
    await expect(forwardIn(tempDir('xp-forward-'), 1)).rejects.toThrow('the forward to port 1 did not start: node: not found');
  });

  it('closes while a client still holds its connection open', async () => {
    fakeRuntime();
    const shim = join(process.env.PATH!.split(delimiter)[0], 'podman');
    writeFileSync(shim, '#!/bin/sh\necho up\nexec sleep 300\n');
    chmodSync(shim, 0o755);
    const fwd = await forwardIn(tempDir('xp-forward-'), 1);
    const held = connect({ port: fwd.port, host: '127.0.0.1', allowHalfOpen: true });
    await new Promise<void>(r => held.on('connect', () => r()));
    await new Promise(r => setTimeout(r, 200));
    try {
      await expect(Promise.race([fwd.close().then(() => 'closed'), new Promise(r => setTimeout(() => r('hung'), 3000))])).resolves.toBe('closed');
    } finally { held.destroy(); }
  });
});
