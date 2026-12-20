// The cases of a workflow and its folder as it was, in the project's folder; it writes only in .xp-engine/ and the engine's own folders, never to a file of the person's.
// cases.mjs hold <name> <folder of cases> [<case still without an answer>...]: the newest third (of five or more with an answer) is held back, its names kept on this computer outside the project, where no builder looks; the names and first lines of the rest are printed.
// cases.mjs prove <name>: the held-back ones by name, once. cases.mjs keep <name> <run's copy>: what that run worked on becomes a case, from the state before it.
// cases.mjs aside <name>: the workflow and its container's files laid aside. cases.mjs undo <name>: put back exactly.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';

const [verb, name, at, ...rest] = process.argv.slice(2);
const flow = `.xp-engine/workflows/${name}`, file = join(flow, 'cases.json');
const fail = why => { process.stderr.write(`${why}\n`); process.exit(1); };
const sha = x => createHash('sha256').update(x).digest('hex');
const read = () => ({ cases: [], ...(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) : {}) });
const write = cases => { fs.mkdirSync(flow, { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(cases, null, 2)}\n`); };
const named = folder => fs.readdirSync(folder).filter(n => !n.startsWith('.')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
const stem = n => (fs.statSync(join(at, n)).isDirectory() ? n : n.slice(0, n.length - extname(n).length));
// Of two with one stem the case is the one with a waiting case's ending, else the first.
const leads = (names, a, b) => { const [x, y] = [a, b].map(n => rest.some(r => extname(r) === extname(n))); return x === y ? names.indexOf(a) < names.indexOf(b) : x; };
// A file named after another ("7 - answer" or "7.md" beside "7.txt") belongs to its case.
const besides = (names, head) => names.filter(n => n !== head && stem(n).startsWith(stem(head)) && (stem(n) === stem(head) ? leads(names, head, n) : !/[\p{L}\p{N}]/u.test(n[stem(head).length])));
// Of this project's workflow, under a folder of the engine's.
const own = (root, fallback) => join(process.env[root] || join(homedir(), fallback), 'xp', `${basename(process.cwd())}-${sha(join(process.cwd(), flow)).slice(0, 12)}`);
const old = join(own('XDG_CACHE_HOME', '.cache'), 'aside'), heldIn = `${own('XDG_STATE_HOME', '.local/state')}.held.json`;
const firstLine = path => (fs.statSync(path).isDirectory() ? named(path).slice(0, 5).join(', ') : fs.readFileSync(path, 'utf-8').split('\n').find(l => l.trim()) ?? '').slice(0, 120);

function hold() {
  if (fs.existsSync(file)) fail(`${file} is there already`);
  const names = named(at), parts = names.flatMap(n => besides(names, n)), all = names.filter(n => !parts.includes(n)), unknown = rest.filter(n => !all.includes(n) && !fs.existsSync(n));
  if (unknown.length) fail(`not in ${at}: ${unknown.join(', ')}`);
  const done = all.filter(n => !rest.includes(n)), held = done.length < 5 ? [] : done.slice(-Math.floor(done.length / 3));
  write({ cases: [] });
  fs.mkdirSync(dirname(heldIn), { recursive: true });
  fs.writeFileSync(heldIn, JSON.stringify(held.map(n => join(at, n))));
  for (const n of all.filter(n => !held.includes(n))) console.log(`${n}${rest.includes(n) ? ' (no answer yet)' : ''}: ${[firstLine(join(at, n)), ...besides(names, n).map(b => `with ${b}`)].join('; ')}`);
  console.log(`${all.length} cases, ${held.length} of them held back and not named here`);
}

function prove() {
  const held = fs.existsSync(heldIn) ? JSON.parse(fs.readFileSync(heldIn, 'utf-8')) : [];
  if (!held.length) fail('no case is held back on this computer');
  fs.rmSync(heldIn);
  for (const n of held) console.log(n);
}

function keep() {
  if (!fs.existsSync(flow)) fail(`no ${flow}`);
  const { start, input } = JSON.parse(fs.readFileSync(join(dirname(at), 'run.json'), 'utf-8'));
  const git = (...args) => { const r = spawnSync('git', ['-C', at, ...args], { maxBuffer: 2 ** 30 }); return r.status ? fail(r.stderr.toString()) : r.stdout; };
  const own = join(flow, 'cases', input), all = read(), before = { without: [], with: {} };
  const lay = (from, to) => { fs.mkdirSync(dirname(to), { recursive: true }); fs.writeFileSync(to, git('cat-file', 'blob', `${start}:${from}`)); };
  const rows = git('diff', '--name-status', '--no-renames', '-z', start, 'HEAD', '--', '.', ':!xp-run', ':!.xp', ':!.xp-engine').toString().split('\0');
  for (let i = 0; i + 1 < rows.length; i += 2) {
    const f = rows[i + 1], to = join('cases', `${input}.before`, f);
    if (rows[i] === 'A') { if (fs.existsSync(f)) before.without.push(f); } else { lay(f, join(flow, to)); before.with[f] = to; }
  }
  lay(`xp-run/in/${input}`, own);
  write({ ...all, cases: [...all.cases.filter(c => c.name !== input), { name: input, input: join('cases', input), before }] });
  console.log(`kept as the case "${input}"`);
}

const PARTS = [flow, '.xp-engine/sandbox'];
const copy = (from, to) => { fs.rmSync(to, { recursive: true, force: true }); if (fs.existsSync(from)) fs.cpSync(from, to, { recursive: true, preserveTimestamps: true }); };
const aside = () => { if (!fs.existsSync(flow)) fail(`no ${flow}`); for (const p of PARTS) copy(p, join(old, p)); };
const undo = () => { if (!fs.existsSync(join(old, flow))) fail('nothing was laid aside'); for (const p of PARTS) if (fs.existsSync(join(old, p))) copy(join(old, p), p); };

const VERBS = { hold, prove, keep, aside, undo };
if (!VERBS[verb] || !name || (['hold', 'keep'].includes(verb) && !at)) fail('cases.mjs hold <name> <folder> [<case without an answer>...] | prove <name> | keep <name> <copy> | aside <name> | undo <name>');
VERBS[verb]();
