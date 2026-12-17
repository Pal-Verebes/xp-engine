// Relay: verbs inside the box become requests in the relay dir; one host server runs them in turn as the workflow's CLI and streams output back; no verdict crosses.
import { spawn } from 'node:child_process';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { running } from './background.js';
import { RELAY_WAIT_MS, STILL_RUNNING } from './claude-code.js';
import { boxed, relayDir, run } from './sandbox.js';
import type { Workflow } from './workflow.js';
import { bringBack, handOut, syncing } from './workspace.js';

export interface RelayIO { stdin: string; out: (s: string) => void; err: (s: string) => void }
// Verbs that start or serve a sandbox, check-harness, and check, which runs a folder's gates as the agents left them: never on the host for the box.
const REFUSED = ['session', 'shell', 'run', 'serve', 'check-harness', 'check'];
const POLL_MS = 50;
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));
// The request in `req/`, the answer's files in `res/`.
const files = (dir: string, id: string) => ({ id, req: join(dir, 'req', `req-${id}.json`), out: join(dir, 'res', `out-${id}`), err: join(dir, 'res', `err-${id}`), code: join(dir, 'res', `code-${id}`) });
// An id the box chose, as a file name: a plain name, never a path.
const ID = /^[\w-]+$/;

// Written whole, then renamed: the other side never reads half a file; created, never opened through a name already there.
function put(path: string, text: string): void {
  writeFileSync(`${path}.tmp`, text, { flag: 'wx' });
  renameSync(`${path}.tmp`, path);
}

// Stdin as the verb gets it: a pipe or /dev/null read whole (it closes), a terminal never (it does not), a stdin with nothing to read yet (EAGAIN) as empty.
export const stdinText = (tty: boolean | undefined, read: () => string): string => {
  if (tty) return '';
  try { return read(); } catch (e) { if ((e as { code?: string }).code === 'EAGAIN') return ''; throw e; }
};

// What the process stands for: every verb gets its stdin, so a verb reading a draft from it works inside a session too.
const processIO = (): RelayIO => ({
  stdin: stdinText(process.stdin.isTTY, () => readFileSync(0, 'utf-8')),
  out: s => { process.stdout.write(s); },
  err: s => { process.stderr.write(s); },
});

// New bytes of a growing file from an offset.
function tail(path: string, from: number): { text: string; at: number } {
  if (!existsSync(path)) return { text: '', at: from };
  const size = statSync(path).size;
  if (size <= from) return { text: '', at: from };
  return { text: readFileSync(path).subarray(from, size).toString(), at: size };
}

// The variable that carries the relay dir into the sandbox: set by sandbox.ts, read here and by a workflow's CLI.
export const RELAY_ENV = 'XP_RELAY';

// Send one request to XP_RELAY and stream its output; returns the exit code, or undefined if withdrawn untaken by `until`.
async function ask(argv: string[], io: RelayIO, until = Infinity): Promise<number | undefined> {
  const dir = process.env[RELAY_ENV] as string;
  const f = files(dir, `${process.pid}-${Math.random().toString(36).slice(2, 10)}`);
  writeFileSync(`${f.req}.tmp`, JSON.stringify({ argv, stdin: io.stdin, session: Boolean(process.env.CLAUDECODE) }));
  renameSync(`${f.req}.tmp`, f.req);
  let out = 0;
  let err = 0;
  for (;;) {
    const done = existsSync(f.code);
    const o = tail(f.out, out);
    const e = tail(f.err, err);
    if (o.text) io.out(o.text);
    if (e.text) io.err(e.text);
    [out, err] = [o.at, e.at];
    if (done) break;
    if (Date.now() > until && withdraw(f.req)) return undefined;
    await sleep(POLL_MS);
  }
  return Number(readFileSync(f.code, 'utf-8'));
}

// The request taken back while the host has not taken it; false once it has.
function withdraw(req: string): boolean {
  try { rmSync(req); return true; } catch { return false; }
}

// The Stop hook's verb within the runtime's 600 s stop budget: the host answers without waiting, the client asks again while the gate runs and answers STILL_RUNNING itself at its budget, its last asks marked so.
async function stopGateAsk(io: RelayIO, budgetMs: number, pauseMs: number): Promise<number> {
  const end = Date.now() + budgetMs;
  for (;;) {
    let err = '';
    // Within two pauses of the end, `--last`: the agent may get control back after this ask, so the host marks a run still going outlived; two, as the last ask may be withdrawn.
    const last = Date.now() + 2 * pauseMs >= end ? ['--last'] : [];
    const code = await ask(['stop-gate', '--no-wait', ...last], { ...io, err: s => { err += s; } }, end);
    const still = code === undefined || err.trim() === STILL_RUNNING;
    if (!still || Date.now() + pauseMs >= end) { io.err(code === undefined ? `${STILL_RUNNING}\n` : err); return code ?? 2; }
    await sleep(pauseMs);
  }
}

// The client: a verb asked of the host; the stop-gate asked again until its verdict or its budget.
export const relay = (argv: string[], io: RelayIO = processIO(), opts: { budgetMs?: number; pauseMs?: number } = {}): Promise<number> =>
  argv[0] === 'stop-gate' ? stopGateAsk(io, opts.budgetMs ?? RELAY_WAIT_MS, opts.pauseMs ?? 10_000) : ask(argv, io).then(c => c as number);

interface Request { argv: string[]; stdin: string; session: boolean }

// Set on a relayed verb: the box's session drives, so main lets a step run while the box is up.
export const RELAYED_ENV = 'XP_RELAYED';

// The client of a request, its pid in the box leading the request's id, has died: the box says so itself, where a stopped client still lives; a failed exec says nothing.
const CLIENT_MS = 10_000;
const clientGone = (cwd: string, id: string): boolean => run(cwd, ['sh', '-c', `[ -d /proc/${parseInt(id, 10)} ] || echo gone`], { timeoutMs: CLIENT_MS }).stdout?.trim() === 'gone';

// One request answered: a refused or unreadable one, or any once the checkout's sandbox marker is gone, is exit 2 with the reason; else the CLI in the checkout, its streams into the files the client tails, stopped once that client is gone, never inside a sync: its git would write on while the box runs.
async function answer(cwd: string, self: string[], req: Request | undefined, f: ReturnType<typeof files>): Promise<number> {
  const verb = req?.argv[0] ?? '';
  const out = openSync(f.out, 'wx');
  let err: number;
  try { err = openSync(f.err, 'wx'); } catch (e) { closeSync(out); rmSync(f.out, { force: true }); throw e; }
  const why = !boxed(cwd) ? 'relay: this checkout has no sandbox marker: nothing runs\n' : !req ? 'relay: unreadable request\n' : REFUSED.includes(verb) ? `${verb}: not from inside the sandbox\n` : '';
  if (why || !req) { writeFileSync(err, why); closeSync(out); closeSync(err); return 2; }
  const env = { ...process.env, [RELAYED_ENV]: '1', ...(req.session ? { CLAUDECODE: '1' } : {}) };
  const child = spawn(self[0], [...self.slice(1), ...req.argv], { cwd, env, stdio: ['pipe', out, err] });
  closeSync(out);
  closeSync(err);
  child.stdin!.end(req.stdin);
  const watch = setInterval(() => { if (clientGone(cwd, f.id) && !syncing(cwd)) { clearInterval(watch); child.kill(); } }, CLIENT_MS);
  return new Promise(resolve => child.on('close', code => { clearInterval(watch); resolve(code ?? 1); }));
}

// A sync that fails (a gate's part holding git's lock) leaves the verb's view as it was: the next land brings back anyway.
const sync = (fn: () => unknown): void => { try { fn(); } catch { /* the land's bring-back decides */ } };

const parse = (text: string): Request | undefined => {
  try { const r = JSON.parse(text) as Request; return Array.isArray(r.argv) ? r : undefined; } catch { return undefined; }
};

// A request file read safely: regular, no link or FIFO followed, refused past the cap; else none.
const REQ_CAP = 64 * 1024 ** 2;
export function readRequest(path: string, cap = REQ_CAP): string | undefined {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return undefined; }
  try {
    if (!fstatSync(fd).isFile()) return undefined;
    const parts: Buffer[] = [];
    let n = 0;
    for (let got = 1; got > 0 && n <= cap; n += got) { const b = Buffer.alloc(Math.min(1 << 16, cap + 1 - n)); got = readSync(fd, b, 0, b.length, null); parts.push(b.subarray(0, got)); }
    return n > cap ? undefined : Buffer.concat(parts).toString('utf-8');
  } finally { closeSync(fd); }
}

// The server: requests one at a time in arrival order until stopped; malformed, oversized or already answered ones are dropped.
export async function serve(w: Workflow, cwd: string, self: string[], until: () => boolean): Promise<void> {
  const dir = relayDir(cwd);
  const reqs = join(dir, 'req');
  while (!until()) {
    // Regular files only, as listed: a folder, link or FIFO the box made there is never taken.
    const mtime = (n: string): number => lstatSync(join(reqs, n), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    const next = readdirSync(reqs, { withFileTypes: true }).filter(e => e.isFile() && /^req-.+\.json$/.test(e.name)).map(e => e.name).sort((a, b) => mtime(a) - mtime(b))[0];
    if (!next) { await sleep(POLL_MS); continue; }
    const id = next.slice(4, -5);
    const f = files(dir, id);
    // A request withdrawn after the listing, or no file: dropped.
    const text = readRequest(f.req);
    if (text === undefined) { withdraw(f.req); continue; }
    const req = ID.test(id) ? parse(text) : undefined;
    rmSync(f.req, { force: true });
    if (!ID.test(id)) continue;
    // The workspace brought in before the verb, the verb's writes handed out before its exit code (the box's copy is the checkout's once the verb returns); skipped while a detached step writes the checkout.
    if (!running(cwd)) sync(() => bringBack(w, cwd));
    try {
      const code = await answer(cwd, self, req, f);
      if (!running(cwd)) sync(() => handOut(w, cwd, true));
      put(f.code, String(code));
    } catch { /* a name already there: never written through */ }
  }
}
