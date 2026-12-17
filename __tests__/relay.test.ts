import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { repo } from './helpers/repo.js';
import { fakeRuntime } from './helpers/runtime.js';
import { tempDir } from './helpers/temp-dir.js';
import { readRequest, relay, serve, stdinText } from '../src/relay.js';
import { STILL_RUNNING } from '../src/claude-code.js';
import { containerOf, relayDir } from '../src/sandbox.js';
import { sandboxDir, scratchDir } from '../src/scratch.js';

// A stand-in for the workflow's CLI: says where and with what it ran, a line to stderr, a late line, then exits 3; logs its start and end.
function fakeCli(): string[] {
  const script = join(tempDir('xp-cli-'), 'cli.mjs');
  writeFileSync(script, `
    import { appendFileSync, readFileSync } from 'node:fs';
    const stdin = readFileSync(0, 'utf-8');
    appendFileSync(process.env.LOG, 'start ' + process.argv[2] + '\\n');
    process.stdout.write('cwd=' + process.cwd() + ' argv=' + process.argv.slice(2).join(',') + ' stdin=' + stdin + ' session=' + (process.env.CLAUDECODE ?? '') + '\\n');
    process.stderr.write('warn\\n');
    setTimeout(() => { process.stdout.write('late\\n'); appendFileSync(process.env.LOG, 'end ' + process.argv[2] + '\\n'); process.exit(3); }, 400);
  `);
  return [process.execPath, script];
}

// A stand-in whose `review` waits for a person and takes 12 s to tidy up at a first SIGTERM, whose `slow` takes 14 s, and whose other verbs end at once.
function slowCli(): string[] {
  const script = join(tempDir('xp-cli-'), 'cli.mjs');
  writeFileSync(script, `
    import { appendFileSync } from 'node:fs';
    const verb = process.argv[2];
    appendFileSync(process.env.LOG, 'start ' + verb + '\\n');
    if (verb === 'review') { setTimeout(() => {}, 60_000); process.once('SIGTERM', () => setTimeout(() => { appendFileSync(process.env.LOG, 'tidied\\n'); process.exit(); }, 12_000)); }
    if (verb === 'slow') setTimeout(() => appendFileSync(process.env.LOG, 'end slow\\n'), 14_000);
  `);
  return [process.execPath, script];
}

const path = process.env.PATH;
let stop = false;
beforeEach(() => { stop = false; process.env.PATH = path; process.env.LOG = join(tempDir('xp-log-'), 'log'); writeFileSync(process.env.LOG, ''); });
afterEach(() => { stop = true; delete process.env.XP_RELAY; delete process.env.CLAUDECODE; });

// A stand-in whose stop-gate says the gate still runs until its third ask, then passes; it logs each ask's argv.
function gateCli(): string[] {
  const script = join(tempDir('xp-cli-'), 'cli.mjs');
  writeFileSync(script, `
    import { appendFileSync, readFileSync } from 'node:fs';
    appendFileSync(process.env.LOG, process.argv.slice(2).join(',') + '\\n');
    const asks = readFileSync(process.env.LOG, 'utf-8').trim().split('\\n').length;
    if (asks < 3) { process.stderr.write(${JSON.stringify(STILL_RUNNING)} + '\\n'); process.exit(2); }
    process.stdout.write('verdict\\n');
  `);
  return [process.execPath, script];
}

function serving(cli = fakeCli(), marked = true): string {
  const cwd = repo();
  for (const d of ['req', 'res']) mkdirSync(join(relayDir(cwd), d), { recursive: true });
  // The host's marker that the checkout's box was started: without it the server runs nothing.
  if (marked) writeFileSync(join(sandboxDir(cwd), 'plugin'), tempDir('xp-plugin-'));
  process.env.XP_RELAY = relayDir(cwd);
  void serve({ name: 'xp', brief: () => null, steps: [] }, cwd, cli, () => stop);
  return cwd;
}

const io = (stdin = '') => {
  const seen: { out: string; err: string; chunks: string[] } = { out: '', err: '', chunks: [] };
  return { seen, io: { stdin, out: (s: string) => { seen.chunks.push(s); seen.out += s; }, err: (s: string) => { seen.err += s; } } };
};

describe('the relay reads stdin unless it is a terminal', () => {
  it('reads a pipe or /dev/null for any verb and never waits on a terminal', () => {
    expect(stdinText(false, () => '{"probe":"api"}')).toBe('{"probe":"api"}');
    expect(stdinText(undefined, () => '')).toBe('');
    expect(stdinText(true, () => { throw new Error('read a terminal'); })).toBe('');
  });

  it('reads a stdin that has nothing to read yet (EAGAIN) as empty, any other failure as itself', () => {
    expect(stdinText(false, () => { throw Object.assign(new Error('EAGAIN: resource temporarily unavailable, read'), { code: 'EAGAIN' }); })).toBe('');
    expect(() => stdinText(false, () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }); })).toThrow('EIO');
  });
});

describe('the relay: every verb from inside the sandbox runs outside', () => {
  it('runs the verb in the checkout, its stdin forwarded, its output streamed before it ends, its exit code returned', async () => {
    const cwd = serving();
    process.env.CLAUDECODE = '1';
    const { seen, io: streams } = io('{"agent_transcript_path":"/t"}');
    const code = await relay(['probe', '--x'], streams);
    expect(code).toBe(3);
    expect(seen.out).toBe(`cwd=${cwd} argv=probe,--x stdin={"agent_transcript_path":"/t"} session=1\nlate\n`);
    expect(seen.err).toBe('warn\n');
    expect(seen.chunks[0]).not.toContain('late');
  });

  it('asks for the stop-gate without the host waiting, and again while the gate still runs, then prints its verdict', async () => {
    serving(gateCli());
    const { seen, io: streams } = io('{}');
    expect(await relay(['stop-gate'], streams, { budgetMs: 60_000, pauseMs: 50 })).toBe(0);
    expect(seen.out).toBe('verdict\n');
    expect(seen.err).toBe('');
    expect(readFileSync(process.env.LOG as string, 'utf-8')).toBe('stop-gate,--no-wait\n'.repeat(3));
  });

  it("marks its polls within two pauses of its budget's end --last, so the host knows the agent gets control back", async () => {
    serving(gateCli());
    const { seen, io: streams } = io('{}');
    expect(await relay(['stop-gate'], streams, { budgetMs: 2200, pauseMs: 1000 })).toBe(2);
    expect(seen.err).toBe(`${STILL_RUNNING}\n`);
    const asks = readFileSync(process.env.LOG as string, 'utf-8').trim().split('\n');
    expect(asks.at(-1)).toBe('stop-gate,--no-wait,--last');
  });

  it('withdraws a stop-gate the host has not taken by its budget and answers that the gate still runs', async () => {
    const cwd = repo();
    for (const d of ['req', 'res']) mkdirSync(join(relayDir(cwd), d), { recursive: true });
    process.env.XP_RELAY = relayDir(cwd);
    const { seen, io: streams } = io('{}');
    expect(await relay(['stop-gate'], streams, { budgetMs: 200, pauseMs: 50 })).toBe(2);
    expect(seen.err).toBe(`${STILL_RUNNING}\n`);
    expect(readdirSync(join(relayDir(cwd), 'req'))).toEqual([]);
  });

  it('skips a request it cannot read and answers the next', async () => {
    const cwd = serving();
    mkdirSync(join(relayDir(cwd), 'req', 'req-gone.json'));
    await new Promise(r => setTimeout(r, 200));
    expect(await relay(['one'], io().io)).toBe(3);
  });

  it('answers one request at a time', async () => {
    serving();
    const [a, b] = await Promise.all([relay(['one'], io().io), relay(['two'], io().io)]);
    expect([a, b]).toEqual([3, 3]);
    const log = readFileSync(process.env.LOG as string, 'utf-8').trim().split('\n').map(l => l.split(' ')[0]);
    expect(log).toEqual(['start', 'end', 'start', 'end']);
  });

  // A client in a process of its own, as in the box: it asks for `verb` and waits; its pid leads the request's name.
  const client = (cwd: string, verb: string): ReturnType<typeof spawn> => {
    const ask = `const fs = require('fs'); const f = ${JSON.stringify(join(relayDir(cwd), 'req'))} + '/req-' + process.pid + '-abc.json';
      fs.writeFileSync(f + '.tmp', JSON.stringify({ argv: [${JSON.stringify(verb)}], stdin: '', session: false })); fs.renameSync(f + '.tmp', f); setInterval(() => {}, 1000);`;
    const p = spawn(process.execPath, ['-e', ask], { stdio: 'ignore' });
    onTestFinished(() => { p.kill('SIGKILL'); });
    return p;
  };
  // The server of a checkout whose box is up, on the fake runtime.
  const boxedServing = (): string => {
    fakeRuntime();
    const cwd = serving(slowCli());
    execFileSync('podman', ['run', '-d', '--name', containerOf(cwd), '-v', `${cwd}:${cwd}`, 'img']);
    return cwd;
  };
  const logged = (line: string): Promise<void> => vi.waitFor(() => expect(readFileSync(process.env.LOG as string, 'utf-8')).toContain(line), { timeout: 5000 });

  it('stops a verb whose client in the box has died, with time to tidy up, so the next is answered', async () => {
    const cwd = boxedServing();
    const dead = client(cwd, 'review');
    await logged('start review');
    // A sync's lock whose holder has died holds nothing back.
    const gone = spawn('true');
    await new Promise(r => gone.on('close', r));
    writeFileSync(join(scratchDir(cwd), 'workspace.lock'), String(gone.pid));
    dead.kill('SIGKILL');
    expect(await Promise.race([relay(['next'], io().io), new Promise(r => setTimeout(r, 40_000, 'still waiting'))])).toBe(0);
    expect(readFileSync(process.env.LOG as string, 'utf-8')).toBe('start review\ntidied\nstart next\n');
  }, 60_000);

  // A verb stopped inside its sync leaves its git writing the workspace, and the server's next hand-out sets the box going under it.
  it('stops no verb inside a sync: the box stands still until its write has ended', async () => {
    const cwd = repo();
    const log = process.env.LOG as string;
    const bin = tempDir('xp-sync-bin-');
    writeFileSync(join(bin, 'podman'), `#!/bin/sh\nfor a; do last="$a"; done\ncase "$1" in inspect) echo true ;; exec) case "$last" in *STOP*) echo stop >> "${log}" ;; *CONT*) echo cont >> "${log}" ;; *) sh -c "$last" ;; esac ;; esac\n`, { mode: 0o755 });
    process.env.PATH = `${bin}:${process.env.PATH}`;
    // The verb's own git alone is slow: a big tree's checkout.
    const slow = tempDir('xp-sync-git-');
    const real = execFileSync('which', ['git'], { encoding: 'utf-8' }).trim();
    writeFileSync(join(slow, 'git'), `#!/bin/sh\ncase "$*" in *"read-tree -u --reset"*) echo writing >> "${log}"; sleep 25; "${real}" "$@"; echo written >> "${log}"; exit ;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
    const cli = join(tempDir('xp-sync-cli-'), 'cli.mjs');
    writeFileSync(cli, `process.env.PATH = ${JSON.stringify(slow)} + ':' + process.env.PATH;
      const { handOut } = await import(${JSON.stringify(join(import.meta.dirname, '..', 'dist', 'workspace.js'))});
      handOut({ name: 'xp', brief: () => null, steps: [], sandbox: () => ({ image: 'i' }) }, ${JSON.stringify(cwd)});`);
    for (const d of ['req', 'res']) mkdirSync(join(relayDir(cwd), d), { recursive: true });
    writeFileSync(join(sandboxDir(cwd), 'plugin'), tempDir('xp-plugin-'));
    void serve({ name: 'xp', brief: () => null, steps: [], sandbox: () => ({ image: 'i' }) }, cwd, [process.execPath, cli], () => stop);
    const dead = client(cwd, 'step');
    await vi.waitFor(() => expect(readFileSync(log, 'utf-8')).toContain('writing'), { timeout: 9000 });
    dead.kill('SIGKILL');
    await vi.waitFor(() => expect(readFileSync(log, 'utf-8')).toContain('written'), { timeout: 45_000, interval: 200 });
    const lines = readFileSync(log, 'utf-8').trim().split('\n');
    expect(lines.slice(lines.indexOf('writing'), lines.indexOf('written'))).not.toContain('cont');
  }, 70_000);

  it('lets the verb of a client that is only stopped, as every sync stops the box, run to its end', async () => {
    const cwd = boxedServing();
    const stopped = client(cwd, 'slow');
    await logged('start slow');
    stopped.kill('SIGSTOP');
    expect(await relay(['next'], io().io)).toBe(0);
    expect(readFileSync(process.env.LOG as string, 'utf-8')).toBe('start slow\nend slow\nstart next\n');
  }, 45_000);

  it('lets a verb run on when the runtime fails to ask its box, whatever its exit', async () => {
    const cwd = boxedServing();
    const bin = tempDir('xp-broken-bin-');
    writeFileSync(join(bin, 'podman'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    process.env.PATH = `${bin}:${process.env.PATH}`;
    client(cwd, 'slow');
    await logged('start slow');
    expect(await relay(['next'], io().io)).toBe(0);
    expect(readFileSync(process.env.LOG as string, 'utf-8')).toBe('start slow\nend slow\nstart next\n');
  }, 45_000);

  it('refuses the verbs that start a sandbox or serve one, shell included', async () => {
    serving();
    for (const verb of ['session', 'shell', 'run', 'serve']) {
      const { seen, io: streams } = io();
      expect(await relay([verb], streams)).toBe(2);
      expect(seen.err).toBe(`${verb}: not from inside the sandbox\n`);
    }
  });

  it('answers nothing to a request whose id is not a plain name, and never writes through a name that is there', async () => {
    const cwd = serving();
    writeFileSync(join(relayDir(cwd), 'req', 'req-a.b.json'), JSON.stringify({ argv: ['one'], stdin: '' }));
    const target = join(tempDir('xp-host-'), 'bashrc');
    writeFileSync(target, 'mine\n');
    symlinkSync(target, join(relayDir(cwd), 'res', 'err-planted'));
    writeFileSync(join(relayDir(cwd), 'req', 'req-planted.json'), JSON.stringify({ argv: ['session'], stdin: '' }));
    await vi.waitFor(() => expect(readdirSync(join(relayDir(cwd), 'req'))).toEqual([]), { timeout: 5000 });
    expect(readdirSync(join(relayDir(cwd), 'res')).sort()).toEqual(['err-planted']);
    expect(readFileSync(target, 'utf-8')).toBe('mine\n');
  });

  it('never waits on a FIFO the box named as a request: the next is answered at once', async () => {
    const cwd = serving();
    const fifo = join(relayDir(cwd), 'req', 'req-fifo.json');
    execFileSync('mkfifo', [fifo]);
    // A writer that fills it after 3 s: a host that opens it waits for it.
    const writer = spawn(process.execPath, ['-e', `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(fifo)}, '{}'), 3000)`], { stdio: 'ignore' });
    const t0 = Date.now();
    try {
      await new Promise(r => setTimeout(r, 200));
      expect(await relay(['one'], io().io)).toBe(3);
      expect(Date.now() - t0).toBeLessThan(2500);
    } finally { try { process.kill(writer.pid as number); } catch { /* gone */ } }
  });

  it('never reads a request through a link, nor one over its cap', async () => {
    const cwd = serving();
    const host = join(tempDir('xp-host-'), 'req.json');
    writeFileSync(host, JSON.stringify({ argv: ['linked'], stdin: '' }));
    symlinkSync(host, join(relayDir(cwd), 'req', 'req-link.json'));
    writeFileSync(join(relayDir(cwd), 'req', 'req-big.json'), JSON.stringify({ argv: ['big'], stdin: 'x'.repeat(65 * 1024 * 1024) }));
    await new Promise(r => setTimeout(r, 800));
    expect(await relay(['one'], io().io)).toBe(3);
    expect(readFileSync(process.env.LOG as string, 'utf-8')).toBe('start one\nend one\n');
  });

  it('reads no more than its cap whatever fstat said: a file that reads past its size is refused', () => {
    // A proc file: fstat says 0 bytes, a read gives more.
    expect(readRequest('/proc/self/status', 64)).toBeUndefined();
    expect(readRequest('/proc/self/status', 1 << 20)).toContain('Name:');
  });

  it('runs no verb once the sandbox marker is gone, saying so', async () => {
    serving(fakeCli(), false);
    const { seen, io: streams } = io();
    expect(await relay(['one'], streams)).toBe(2);
    expect(seen.err).toBe('relay: this checkout has no sandbox marker: nothing runs\n');
    expect(readFileSync(process.env.LOG as string, 'utf-8')).toBe('');
  });
});
