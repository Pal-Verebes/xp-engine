#!/usr/bin/env node
// For a workflow in code that carries its own engine: `vendor <package>` copies this engine to <package>/vendor/engine; `verify <package> --engine <engine folder>` says whether a copy is unchanged and is its release's.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ENGINE = join(import.meta.dirname, '..');
// Copied as Apache-2.0 asks, outside the checksum of the code, as package.json is.
const LEGAL = ['LICENSE', 'NOTICE'];
const APART = ['package.json', ...LEGAL];
const sha256 = data => createHash('sha256').update(data).digest('hex');
const filesUnder = (dir, at = '') => readdirSync(join(dir, at), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? filesUnder(dir, `${at}${e.name}/`) : [`${at}${e.name}`]));
// SHA-256 over "<path>\n<file's sha256>\n" of each file, by path.
const hashOf = dir => sha256(filesUnder(dir).filter(f => !APART.includes(f)).sort().map(f => `${f}\n${sha256(readFileSync(join(dir, f)))}\n`).join(''));
const answer = (code, line) => { (code === 2 ? process.stderr : process.stdout).write(`${line}\n`); return code; };

function vendor(dir) {
  const to = join(dir, 'vendor', 'engine');
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  for (const f of ['dist', 'sandbox', ...LEGAL]) cpSync(join(ENGINE, f), join(to, f), { recursive: true });
  const { name, version, type, main, types, license } = JSON.parse(readFileSync(join(ENGINE, 'package.json'), 'utf-8'));
  writeFileSync(join(to, 'package.json'), `${JSON.stringify({ name, version, type, main, types, license, tag: `engine-v${version}`, sha256: hashOf(to) }, null, 2)}\n`);
  return answer(0, to);
}

function verify(copy, engine) {
  const recorded = JSON.parse(readFileSync(join(copy, 'package.json'), 'utf-8')), now = hashOf(copy);
  if (now !== recorded.sha256) return answer(1, `edited recorded ${recorded.sha256} computed ${now}`);
  const git = (cwd, ...args) => spawnSync('git', ['-C', cwd, ...args], { maxBuffer: Infinity });
  const where = git(engine, 'rev-parse', '--show-toplevel', '--show-prefix');
  if (where.status !== 0) return answer(2, `not a git checkout ${engine}`);
  // From the top: git archive in a subfolder archives nothing.
  const [top, prefix] = where.stdout.toString().split('\n');
  const tar = git(top, 'archive', '--format=tar', `${recorded.tag}:${prefix}`, 'dist', 'sandbox');
  if (tar.status !== 0) return answer(2, `no tag ${recorded.tag}`);
  const out = mkdtempSync(join(tmpdir(), 'verify-'));
  try {
    spawnSync('tar', ['-x', '-C', out], { input: tar.stdout });
    const tagged = hashOf(out);
    return tagged === now ? answer(0, `ok ${recorded.tag} ${now}`) : answer(1, `mismatch ${recorded.tag} recorded ${now} computed ${tagged}`);
  } finally { rmSync(out, { recursive: true, force: true }); }
}

const [verb, pkg, flag, engine] = process.argv.slice(2), dir = resolve(pkg ?? '.');
if (verb === 'vendor' && pkg && !flag && existsSync(join(dir, 'package.json'))) process.exitCode = vendor(dir);
else if (verb === 'verify' && flag === '--engine' && engine && existsSync(join(dir, 'vendor/engine/package.json'))) process.exitCode = verify(join(dir, 'vendor', 'engine'), resolve(engine));
else process.exitCode = answer(2, 'Usage: vendor.mjs vendor <workflow package> | verify <workflow package> --engine <engine folder in a git checkout>');
