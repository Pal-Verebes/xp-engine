// Projects with unsaved work and a workflow in each, the CLI's verbs on them as a person's session calls them, and the snapshot that says whether anything moved.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import { dirname, join } from 'node:path';
import { vi } from 'vitest';
import { cli } from '../../src/cli.js';
import { tempDir } from './temp-dir.js';

export const FLOW = '.xp-engine/workflows/job';
export const run = (cwd: string, cmd: string, args: string[], env = process.env): SpawnSyncReturns<string> => spawnSync(cmd, args, { cwd, env: { ...env, NODE_TEST_CONTEXT: undefined }, encoding: 'utf-8', maxBuffer: 1e9 });
export const ok = (cwd: string, cmd: string, args: string[], env = process.env): string => execFileSync(cmd, args, { cwd, env, encoding: 'utf-8', maxBuffer: 1e9, stdio: ['ignore', 'pipe', 'pipe'] });
export function put(root: string, file: string, text: string | Buffer, mode?: number): void {
  const f = join(root, file);
  fs.mkdirSync(dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  if (mode) fs.chmodSync(f, mode);
}
export const get = (root: string, file: string): string => fs.readFileSync(join(root, file), 'utf-8');
export const there = (root: string, file: string): boolean => Boolean(fs.lstatSync(join(root, file), { throwIfNoEntry: false }));

export interface Said { code: number; out: string; err: string; copy: string }
// One call of the CLI in a folder, under an environment of its own; `copy`: the first line it printed.
export async function call(cwd: string, argv: string[], env?: NodeJS.ProcessEnv): Promise<Said> {
  const [out, err] = [process.stdout, process.stderr].map(s => vi.spyOn(s, 'write').mockImplementation(() => true));
  const was = { cwd: process.cwd(), env: { ...process.env } };
  // Set name by name: a swapped object would leave the process's own HOME, which Node asks.
  const setEnv = (to: NodeJS.ProcessEnv): void => { for (const k of new Set([...Object.keys(process.env), ...Object.keys(to)])) if (to[k] === undefined) delete process.env[k]; else process.env[k] = to[k]; };
  process.chdir(cwd);
  if (env) setEnv(env);
  try {
    const code = await cli(argv);
    const [o, e] = [out, err].map(s => s.mock.calls.map(c => String(c[0])).join(''));
    return { code, out: o, err: e, copy: o.split('\n')[0] };
  } finally { setEnv(was.env); process.chdir(was.cwd); out.mockRestore(); err.mockRestore(); }
}
// Of a workflow the person accepted as it stands.
export const start = async (dir: string, what: string, env?: NodeJS.ProcessEnv): Promise<Said> => { await call(dir, [FLOW, 'mark'], env); return call(dir, [FLOW, 'start', what], env); };
// A last step that moved the brief away and landed.
export const ended = (copy: string): void => { run(copy, 'git', ['rm', '-rqf', '--ignore-unmatch', 'xp-run/briefs']); run(copy, 'git', ['commit', '-q', '--allow-empty', '-m', 'job [x]: last']); };
export const take = (dir: string, copy: string, env?: NodeJS.ProcessEnv): Promise<Said> => { ended(copy); return call(dir, [FLOW, 'take', copy], env); };
// What the engine does after a step.
export const land = (copy: string, env?: NodeJS.ProcessEnv): void => { ok(copy, 'git', ['add', '-A'], env); ok(copy, 'git', ['commit', '-q', '--allow-empty', '-m', 'job [x]: step'], env); };

export const walk = (dir: string, sub = ''): string[] =>
  fs.readdirSync(join(dir, sub), { withFileTypes: true }).flatMap(e => { const f = join(sub, e.name); return e.isDirectory() ? [f, ...walk(dir, f)] : [f]; });
// Every path, .git included: mode, size, time and bytes, where a link points.
export const snap = (dir: string): Record<string, string> => Object.fromEntries(['.', ...walk(dir)].map(f => {
  const s = fs.lstatSync(join(dir, f), { bigint: true });
  const bytes = s.isFile() ? createHash('sha1').update(fs.readFileSync(join(dir, f))).digest('hex') : s.isSymbolicLink() ? fs.readlinkSync(join(dir, f)) : '';
  return [f, `${s.mode.toString(8)} ${s.isDirectory() ? '' : s.size} ${s.mtimeNs} ${bytes}`];
}));
export const differ = (a: Record<string, string>, b: Record<string, string>): string[] => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(f => a[f] !== b[f]);

export const fresh = (name: string): string => fs.realpathSync(tempDir(`${name}-`));
export const gitHere = (dir: string): void => { ok(dir, 'git', ['init', '-q', '-b', 'main']); };
export const commit = (dir: string): void => { ok(dir, 'git', ['add', '-A']); ok(dir, 'git', ['commit', '-q', '-m', 'one']); };
export const STEPS = [
  { name: 'one', prompt: 'prompts/one.md', agent: 'writer', reads: ['.'], writes: ['.'], gate: 'ok' },
  { name: 'last', gate: 'mkdir -p xp-run/done && mv "$BRIEF" xp-run/done/' },
];
export function flow(dir: string, cases: object = {}, spec: object = { sandbox: false }): void {
  put(dir, `${FLOW}/workflow.json`, JSON.stringify({ name: 'job', briefs: 'xp-run/briefs', steps: STEPS, ...spec }));
  put(dir, `${FLOW}/prompts/one.md`, 'Do it.\n');
  put(dir, `${FLOW}/gates/ok`, '#!/bin/sh\ntest -f made.txt\n', 0o755);
  put(dir, `${FLOW}/design.md`, 'THE DESIGN names what was held back\n');
  put(dir, `${FLOW}/cases.json`, JSON.stringify(cases));
}
// A changed tracked file, a new one, a staged one.
export function unsaved(dir: string, tracked: string): void {
  fs.appendFileSync(join(dir, tracked), '// mine, unsaved\n');
  put(dir, 'new of mine.txt', 'new\n');
  put(dir, 'staged.txt', 'staged\n');
  ok(dir, 'git', ['add', 'staged.txt']);
}

// A shop whose test imports its own package through node_modules, as an installed workspace links it.
export function nodeProject(name: string): string {
  const dir = fresh(name);
  gitHere(dir);
  put(dir, '.gitignore', 'node_modules/\nsecret.env\n*.log\n');
  put(dir, 'package.json', JSON.stringify({ name: 'shop', type: 'module' }));
  put(dir, 'packages/price/package.json', JSON.stringify({ name: 'price', type: 'module', main: 'index.js' }));
  put(dir, 'packages/price/index.js', '#!/usr/bin/env node\nexport const total = (a, b) => a + b;\n', 0o755);
  put(dir, 'shop.test.js', "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { total } from 'price';\ntest('total', () => assert.equal(total(2, 3), 5));\n");
  fs.mkdirSync(join(dir, 'node_modules'));
  fs.symlinkSync('../packages/price', join(dir, 'node_modules/price'));
  flow(dir);
  put(dir, '.xp-engine/sandbox/mounts', '# installed here\nnode_modules\n');
  commit(dir);
  put(dir, 'secret.env', 'KEY=hunter2\n');
  unsaved(dir, 'packages/price/index.js');
  return dir;
}

// Links that stay, and links that leave the project.
export function linkProject(name: string): { dir: string; out: string } {
  const dir = fresh(name), out = fresh(`${name}-outside`), up = dir.slice(dir.lastIndexOf('/') + 1);
  put(out, 'theirs.txt', 'not the project\n');
  put(out, 'folder/deep.txt', 'not the project\n');
  gitHere(dir);
  put(dir, 'real/data.txt', 'data\n');
  for (const [link, to] of [['inside', 'real/data.txt'], ['absolute', join(dir, 'real/data.txt')], ['absolute-folder', join(dir, 'real')], ['out-and-back', `../${up}/real/data.txt`], ['leaves', join(out, 'theirs.txt')], ['leaves-folder', join(out, 'folder')]]) fs.symlinkSync(to, join(dir, link));
  flow(dir);
  commit(dir);
  unsaved(dir, 'real/data.txt');
  return { dir, out };
}

// Letters and their answers in a folder without git, one of them a past case.
export const ANSWER = 'Dear Ilse, the lake house is free that week.';
export function letters(name: string): string {
  const dir = fresh(name);
  for (const [f, text] of [['01 Bettina', 'is it warm'], ['01 Bettina - answer', 'It is.'], ['02 Ilse', 'is the lake house free'], ['02 Ilse - answer', ANSWER], ['03 Noor', 'and in may']]) put(dir, `mails/${f}.txt`, `${text}\n`);
  put(dir, 'bookings.csv', 'ilse,lake house\n');
  put(dir, '.env', 'SECRET=hunter2\n');
  flow(dir, { cases: [{ name: 'ilse', input: 'mails/02 Ilse.txt', answer: 'mails/02 Ilse - answer.txt', before: { without: ['mails/02 Ilse - answer.txt', 'mails/03 Noor.txt'], with: { 'bookings.csv': 'cases/bookings.csv' } } }] });
  put(dir, `${FLOW}/cases/bookings.csv`, 'nobody yet\n');
  return dir;
}
