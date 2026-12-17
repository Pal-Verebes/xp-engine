// Inside the sandbox every `xp-engine` call is relayed to the host before it touches the checkout.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { sandboxDir } from '../src/scratch.js';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { project } from './helpers/folder.js';
import { cli, folderPath, ROOT } from '../src/cli.js';
import { relay, serve } from '../src/relay.js';
import { relayDir } from '../src/sandbox.js';

const stops: (() => void)[] = [];
afterEach(() => { for (const s of stops.splice(0)) s(); delete process.env.XP_RELAY; vi.restoreAllMocks(); });

// A folder's box: the relay server as `src/cli.ts` starts it, bound to the folder, without XP_RELAY; the inside call's streams caught.
async function fromBox(argv: string[], direct?: (argv: string[]) => Promise<number>): Promise<{ code: number; out: string; err: string }> {
  const cwd = project();
  for (const d of ['req', 'res']) mkdirSync(join(relayDir(cwd), d), { recursive: true });
  // The host's marker that the box was started: the server runs a verb only with it.
  writeFileSync(join(sandboxDir(cwd), 'plugin'), ROOT);
  const cliJs = join(ROOT, 'dist', 'cli.js');
  const host = `delete process.env.XP_RELAY; process.argv.splice(1, 0, ${JSON.stringify(cliJs)}); await import(${JSON.stringify(pathToFileURL(cliJs).href)});`;
  let stop = false;
  stops.push(() => { stop = true; });
  void serve({ name: 'hello', brief: () => null, steps: [] }, cwd, [process.execPath, '--input-type=module', '-e', host, folderPath('hello', cwd)], () => stop);
  process.env.XP_RELAY = relayDir(cwd);
  const seen = { out: '', err: '' };
  vi.spyOn(process.stdout, 'write').mockImplementation(s => { seen.out += String(s); return true; });
  vi.spyOn(process.stderr, 'write').mockImplementation(s => { seen.err += String(s); return true; });
  // stdin a terminal: the client reads none (a worker's fd 0 answers EAGAIN).
  const saved = { dir: process.cwd(), tty: process.stdin.isTTY };
  process.stdin.isTTY = true;
  process.chdir(cwd);
  try { const code = direct ? await direct(argv.slice(1)) : await cli(argv); return { code, ...seen }; } finally { process.chdir(saved.dir); process.stdin.isTTY = saved.tty; }
}

describe('xp-engine inside a folder\'s sandbox', () => {
  it('runs the verb outside, the folder named once', async () => {
    const r = await fromBox(['hello', 'report']);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toBe('**Total:** 0 steps landed, 0 failed attempts, 0m 0s, 0 tokens\n');
  });

  it('runs check inside, never relayed: it reads the folder as it stands, an agent\'s edit too, and runs its gates', async () => {
    const r = await fromBox(['hello', 'check']);
    expect(r.out).toContain('PASS names');
    expect(r.err).toBe('');
    // Asked of the server by hand, it is refused.
    const forged = await fromBox(['hello', 'check'], relay);
    expect(forged).toEqual({ code: 2, out: '', err: 'check: not from inside the sandbox\n' });
  });

  it('refuses a verb that starts a sandbox, and the harness check, which names no folder', async () => {
    for (const [argv, verb] of [[['hello', 'run'], 'run'], [['check-harness', 'codex'], 'check-harness']] as const) {
      const r = await fromBox([...argv]);
      expect(r.code).toBe(2);
      expect(r.err).toBe(`${verb}: not from inside the sandbox\n`);
    }
  });
});
