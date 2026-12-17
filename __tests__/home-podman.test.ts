// The box's home on the real runtime: only where podman and a node image are present.
import { describe, it, expect, vi } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { repo } from './helpers/repo.js';
import { tempDir } from './helpers/temp-dir.js';
import { started } from './helpers/ready.js';
import { clearTranscripts, containerOf, homeDir, run, sandboxUp, startSandbox, stopSandbox, withCopyBox } from '../src/sandbox.js';
import { ROOT } from '../src/cli.js';
import { sandboxDir, scratchDir } from '../src/scratch.js';
import { take } from '../src/take.js';
import { workspaceDir } from '../src/workspace.js';
import type { Workflow } from '../src/workflow.js';

const IMAGE = 'docker.io/library/node:22-slim';
const present = spawnSync('podman', ['image', 'exists', IMAGE]).status === 0;
const w: Workflow = { name: 'xp', brief: () => null, steps: [], sandbox: () => ({ image: IMAGE, mounts: ['deps'] }) };

describe.runIf(present)('the box\'s home, only ever through the runtime', () => {
  const HUMANS = ['.credentials.json', 'auth.json', 'history.jsonl', 'file-history/x.json', 'projects/p/s1/subagents/h.jsonl'];
  // A boxed checkout on podman with the engine's own plugin (its dist holds the in-box clean), and a host folder the box cannot see, holding the human's files.
  function boxedHome(): { cwd: string; home: string; host: string } {
    process.env.HOME = tempDir('xp-home-');
    const cwd = repo();
    mkdirSync(workspaceDir(cwd), { recursive: true });
    startSandbox(w, cwd, ROOT);
    const host = tempDir('xp-host-');
    for (const f of HUMANS) { mkdirSync(dirname(join(host, f)), { recursive: true }); writeFileSync(join(host, f), 'the human\'s'); }
    return { cwd, home: homeDir(cwd), host };
  }
  const intact = (host: string): string[] => HUMANS.filter(f => !existsSync(join(host, f)));
  // Every regular file under a host folder the box cannot write, read without following a link.
  const textsUnder = (dir: string): string => existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => readFileSync(join(e.parentPath, e.name), 'utf-8')).join('') : '';
  // `act` again and again for `ms` once `loop` runs in the box (its marker in the workspace), or until the human's files are hit.
  async function racing(cwd: string, host: string, loop: string, act: () => void, ms: number): Promise<number> {
    const child = await started(join(workspaceDir(cwd), '.racing'), () => spawn('podman', ['exec', containerOf(cwd), 'sh', '-c', `: > ${join(cwd, '.racing')}; ${loop}`], { stdio: 'ignore' }));
    let n = 0;
    try {
      for (const end = Date.now() + ms; Date.now() < end && !intact(host).length; n++) act();
    } finally {
      try { if (child.pid) process.kill(child.pid); } catch { /* the exec ended with its box */ }
    }
    return n;
  }
  // The box swapping each harness folder for a link to the human's folder and back.
  const swap = (home: string, host: string): string => `cd ${home}; while :; do for d in .claude .codex; do mv $d .r$d 2>/dev/null; ln -s ${host} $d; rm -f $d; mv .r$d $d 2>/dev/null; mkdir -p .claude/file-history .claude/projects/p/s1/subagents .codex; touch .codex/history.jsonl; done; done`;

  it('never reaches the human\'s files through links the box planted, absolute, ../ or at a login, at a land or a stop', () => {
    const { cwd, home, host } = boxedHome();
    try {
      const rel = relative(join(home, '.local', 'share'), host);
      expect(run(cwd, ['sh', '-c', `cd ${home} && rm -rf .claude/projects .codex && ln -s ${host}/projects .claude/projects && ln -s ${relative(home, host)} .codex && ln -s ${host}/.credentials.json .claude/.credentials.json && mkdir -p .local/share && ln -s ${rel} .local/share/opencode`]).code).toBe(0);
      clearTranscripts(cwd, 'work');
    } finally { stopSandbox(cwd); }
    expect(intact(host)).toEqual([]);
    expect(textsUnder(join(scratchDir(cwd), 'transcripts'))).not.toContain('the human');
    expect(textsUnder(join(sandboxDir(cwd), 'logins'))).not.toContain('the human');
  }, 120_000);

  it('keeps the home in a named volume: none on the host, seeded, shared with a copy box, gone at the stop', async () => {
    const { cwd, home } = boxedHome();
    const volume = `${containerOf(cwd)}-home`;
    try {
      expect(existsSync(home)).toBe(false);
      expect(run(cwd, ['sh', '-c', `test -w $HOME && cat $HOME/.claude.json && echo main > $HOME/note`]).stdout).toContain('hasCompletedOnboarding');
      const dir = tempDir('xp-copy-');
      expect(await withCopyBox(cwd, w.sandbox!(cwd)!, dir, async () => run(dir, ['cat', join(home, 'note')]).stdout)).toBe('main\n');
    } finally { stopSandbox(cwd); }
    expect(spawnSync('podman', ['volume', 'exists', volume]).status).toBe(1);
  }, 120_000);

  it('takes a folder\'s links by their targets as written, relative, absolute and dangling, beside its files', () => {
    const { cwd, home, host } = boxedHome();
    try {
      expect(run(cwd, ['sh', '-c', `mkdir -p ${home}/up/sub && cd ${home}/up && echo f > sub/f && ln -s sub/f near && ln -s ../near sub/back && ln -s ${host}/auth.json far && ln -s none/at/all gone`]).code).toBe(0);
      const { files, links, cut, failed } = take('podman', containerOf(cwd), `${home}/up/.`, 1 << 20);
      expect({ cut, failed }).toEqual({ cut: undefined, failed: false });
      expect(files.map(([n, d]) => [n, d?.toString()])).toEqual([['sub/f', 'f\n']]);
      expect(links.sort()).toEqual([['far', `${host}/auth.json`], ['gone', 'none/at/all'], ['near', 'sub/f'], ['sub/back', '../near']]);
    } finally { stopSandbox(cwd); }
  }, 120_000);

  it('lands within seconds over a stage of loops, devices, FIFOs, a sparse gigabyte and a locked folder, keeping regular files only, under the cap', () => {
    const { cwd, home, host } = boxedHome();
    const sub = join(home, '.claude', 'projects', 'p', 's1', 'subagents');
    const deep = 'd'.repeat(120) + '/' + 'e'.repeat(120);
    const plant = `mkdir -p ${sub}/${deep} && cd ${sub} && echo '{"t":1}' > agent-1.jsonl && echo deep > ${deep}/x.jsonl && ln -s . a && ln -s . b && ln -s ${host} human && ln -s /dev/zero zero && mkfifo fifo && truncate -s 1G sparse && mkdir locked && echo in > locked/f && ln -s /etc/passwd locked/pw && chmod 000 locked`;
    let took = 0;
    try {
      expect(run(cwd, ['sh', '-c', plant]).code).toBe(0);
      const t0 = Date.now();
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const { clearTranscripts } = await import(${JSON.stringify(join(ROOT, 'dist', 'sandbox.js'))}); clearTranscripts(${JSON.stringify(cwd)}, 'work'); console.log('landed');`], { encoding: 'utf-8', timeout: 60_000, env: process.env });
      took = Date.now() - t0;
      expect(r.stdout.trim()).toBe('landed');
    } finally { stopSandbox(cwd); }
    expect(took).toBeLessThan(10_000);
    const keep = join(scratchDir(cwd), 'transcripts');
    // Walked by find, which follows no link: anything but a readable folder or a regular file is a finding.
    const odd = spawnSync('find', [keep, '(', '!', '-type', 'f', '!', '-type', 'd', ')', '-o', '(', '-type', 'd', '!', '-perm', '-u=rx', ')'], { encoding: 'utf-8' });
    expect(`${odd.stdout}${odd.stderr}`).toBe('');
    expect(Number(spawnSync('du', ['-sb', '--apparent-size', keep], { encoding: 'utf-8' }).stdout.split('\t')[0])).toBeLessThanOrEqual(64 * 1024 * 1024 + 1024 * 1024);
    expect(spawnSync('grep', ['-r', '-l', 'the human', keep], { encoding: 'utf-8' }).stdout).toBe('');
  }, 120_000);

  it('keeps no login over its cap, says so once, and starts again', () => {
    const { cwd } = boxedHome();
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    let said = '';
    try {
      expect(run(cwd, ['sh', '-c', `truncate -s 2200M ${homeDir(cwd)}/.claude/.credentials.json`]).code).toBe(0);
      stopSandbox(cwd);
      said = err.mock.calls.map(c => String(c[0])).join('');
    } finally { err.mockRestore(); }
    expect(existsSync(join(sandboxDir(cwd), 'logins', '.claude', '.credentials.json'))).toBe(false);
    expect(said.split('\n').filter(l => l.includes('.credentials.json'))).toHaveLength(1);
    try { startSandbox(w, cwd, ROOT); expect(sandboxUp(cwd)).toBe(true); } finally { stopSandbox(cwd); }
  }, 180_000);

  it('takes a stopped box\'s transcripts and login at its stop', () => {
    const { cwd } = boxedHome();
    try {
      expect(run(cwd, ['sh', '-c', `mkdir -p $HOME/.claude/projects/p/s1/subagents && echo '{"t":1}' > $HOME/.claude/projects/p/s1/subagents/agent-1.jsonl && echo '{"box":"own"}' > $HOME/.claude/.credentials.json`]).code).toBe(0);
      spawnSync('podman', ['stop', '-t', '0', containerOf(cwd)], { stdio: 'ignore' });
    } finally { stopSandbox(cwd); }
    expect(readFileSync(join(sandboxDir(cwd), 'logins', '.claude', '.credentials.json'), 'utf-8')).toBe('{"box":"own"}\n');
    expect(spawnSync('grep', ['-r', '-l', '"t":1', join(scratchDir(cwd), 'transcripts')], { encoding: 'utf-8' }).stdout).toContain('agent-1.jsonl');
  }, 120_000);

  it('bounds a clean the box stops: the land goes on within the limit, the box killed, one line', async () => {
    const { cwd } = boxedHome();
    let took = 0, out = '';
    try {
      // Every other process of the box stopped as it starts, the clean among them; its marker in the workspace once it holds.
      const stopper = `kill -STOP -1 2>/dev/null; : > ${join(cwd, '.stopper')}; while :; do kill -STOP -1 2>/dev/null; done`;
      await started(join(workspaceDir(cwd), '.stopper'), () => spawn('podman', ['exec', '-d', containerOf(cwd), 'sh', '-c', stopper], { stdio: 'ignore' }));
      const t0 = Date.now();
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const { clearTranscripts, sandboxUp } = await import(${JSON.stringify(join(ROOT, 'dist', 'sandbox.js'))}); clearTranscripts(${JSON.stringify(cwd)}, 'work'); console.log(sandboxUp(${JSON.stringify(cwd)}) ? 'up' : 'killed');`], { encoding: 'utf-8', timeout: 100_000, env: process.env });
      took = Date.now() - t0;
      out = `${r.stdout}|${r.stderr}`;
    } finally {
      // The stopped box removed first, its /tmp with it: a stop's own clean would wait on it too.
      spawnSync('podman', ['rm', '-f', '-v', '-t', '0', containerOf(cwd)], { stdio: 'ignore' });
      stopSandbox(cwd);
    }
    expect(took).toBeLessThan(60_000);
    expect(out).toMatch(/^killed\n\|/);
    expect(out.split('\n').filter(l => l.includes('clean'))).toHaveLength(1);
  }, 180_000);

  it('cleans at a land while the box and a second host process race it: the human\'s files stay', async () => {
    const { cwd, home, host } = boxedHome();
    const marker = join(tempDir('xp-mark-'), 'other');
    const other = await started(marker, () => spawn(process.execPath, ['--input-type=module', '-e', `const { clearTranscripts } = await import(${JSON.stringify(join(ROOT, 'dist', 'sandbox.js'))}); (await import('node:fs')).writeFileSync(${JSON.stringify(marker)}, ''); for (const end = Date.now() + 8000; Date.now() < end;) clearTranscripts(${JSON.stringify(cwd)}, 'b');`], { stdio: 'ignore', env: process.env }));
    try {
      await racing(cwd, host, swap(home, host), () => { clearTranscripts(cwd, 'work'); }, 10_000);
    } finally { try { if (other.pid) process.kill(other.pid); } catch { /* done */ } stopSandbox(cwd); }
    expect(intact(host)).toEqual([]);
  }, 120_000);

});
