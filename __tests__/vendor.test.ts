// The engine copied into a workflow in code, and the copy held against its release.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../src/cli.js';
import { git } from './helpers/repo.js';
import { tempDir } from './helpers/temp-dir.js';

const run = (engine: string, args: string[], env = {}): { status: number | null; out: string; err: string } => {
  const r = spawnSync('node', [join(engine, 'scripts', 'vendor.mjs'), ...args], { encoding: 'utf-8', env: { ...process.env, ...env } });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

// A git repo holding engine/ at tag engine-v1.0.0, and a package with that engine copied in.
function tagged({ tag = true, edit = false } = {}): { engine: string; pkg: string } {
  const repo = tempDir('vendor-repo-'), engine = join(repo, 'engine'), pkg = tempDir('vendor-pkg-');
  git(repo, 'init', '-q');
  for (const d of ['dist', 'sandbox', 'scripts']) mkdirSync(join(engine, d), { recursive: true });
  cpSync(join(ROOT, 'scripts', 'vendor.mjs'), join(engine, 'scripts', 'vendor.mjs'));
  for (const [f, text] of [['package.json', '{"name":"@xp/engine","version":"1.0.0","type":"module"}'], ['dist/a.js', 'export {};\n'], ['sandbox/Containerfile', 'FROM scratch\n'], ['LICENSE', 'L'], ['NOTICE', 'N']]) writeFileSync(join(engine, f), text);
  git(repo, 'add', '-A');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'engine');
  if (tag) git(repo, 'tag', 'engine-v1.0.0');
  if (edit) writeFileSync(join(engine, 'dist', 'a.js'), 'edited');
  writeFileSync(join(pkg, 'package.json'), '{}');
  expect(run(engine, ['vendor', pkg])).toMatchObject({ status: 0, out: `${join(pkg, 'vendor', 'engine')}\n` });
  return { engine, pkg };
}

describe('a workflow\'s own copy of the engine', () => {
  it('holds the built files, the sandbox\'s recipe and the licence, under its release\'s name; a folder that is no package is refused', () => {
    const { engine, pkg } = tagged(), copy = join(pkg, 'vendor', 'engine');
    expect(readdirSync(copy).sort()).toEqual(['LICENSE', 'NOTICE', 'dist', 'package.json', 'sandbox']);
    expect(JSON.parse(readFileSync(join(copy, 'package.json'), 'utf-8'))).toMatchObject({ name: '@xp/engine', version: '1.0.0', tag: 'engine-v1.0.0' });
    const none = tempDir('vendor-none-');
    expect(run(engine, ['vendor', none])).toMatchObject({ status: 2, err: expect.stringMatching(/^Usage: /) });
    expect(existsSync(join(none, 'vendor'))).toBe(false);
  });

  it('is ok, edited by hand, not its tag\'s, or cannot be told; no folder is left behind', () => {
    const tmp = tempDir('vendor-tmp-');
    const verify = (pkg: string, engine: string) => run(engine, ['verify', pkg, '--engine', engine], { TMPDIR: tmp });
    const ok = tagged(), other = tagged({ edit: true }), none = tagged({ tag: false });
    expect(verify(ok.pkg, ok.engine)).toMatchObject({ status: 0, out: expect.stringMatching(/^ok engine-v1\.0\.0 [0-9a-f]{64}\n$/) });
    expect(verify(other.pkg, other.engine)).toMatchObject({ status: 1, out: expect.stringMatching(/^mismatch engine-v1\.0\.0 recorded [0-9a-f]{64} computed [0-9a-f]{64}\n$/) });
    expect(verify(none.pkg, none.engine)).toMatchObject({ status: 2, err: 'no tag engine-v1.0.0\n' });
    expect(run(ok.engine, ['verify', ok.pkg, '--engine', tmp])).toMatchObject({ status: 2, err: `not a git checkout ${tmp}\n` });
    writeFileSync(join(ok.pkg, 'vendor', 'engine', 'dist', 'a.js'), 'edited');
    expect(verify(ok.pkg, ok.engine)).toMatchObject({ status: 1, out: expect.stringMatching(/^edited /) });
    expect(readdirSync(tmp)).toEqual([]);
  });
});
