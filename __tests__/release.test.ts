// The release tags the commit it archived and tested, only when its committed dist/ is what it built, and refuses a wrong argument or a taken tag before the pass.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const git = (cwd: string, ...args: string[]): string => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf-8' }).stdout.trim();

// A repo shaped as the engine's: two packages, the built files committed as `built` says.
function repo(built: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'release-'));
  mkdirSync(join(dir, 'scripts'));
  for (const d of ['dist', 'skeleton']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'dist/x.js'), built);
  writeFileSync(join(dir, 'skeleton', 'x'), '');
  copyFileSync(resolve(import.meta.dirname, '..', 'scripts', 'release.sh'), join(dir, 'scripts', 'release.sh'));
  writeFileSync(join(dir, 'package.json'), '{"version": "9.9.9"}\n');
  git(dir, 'init', '-q');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'tested');
  return dir;
}

// A pnpm whose build writes `fresh` where the engine's builds write, cleaning nothing as tsc does, logging every call; `extra` runs on each call too.
function pnpm(log: string, extra = ''): string {
  const bin = mkdtempSync(join(tmpdir(), 'bin-'));
  writeFileSync(join(bin, 'pnpm'), `#!/bin/sh\necho "$*" >> "${log}"\n${extra}\nif [ "$1" = build ]; then case "$PWD" in */skeleton) ;; *) mkdir -p dist && echo fresh > dist/x.js ;; esac; fi\n`);
  chmodSync(join(bin, 'pnpm'), 0o755);
  return bin;
}

const release = (dir: string, bin: string, ...args: string[]) => spawnSync('sh', [join(dir, 'scripts', 'release.sh'), ...args], { encoding: 'utf-8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
const tags = (dir: string): string => git(dir, 'tag', '-l');

describe('the release script', () => {
  it('tags the commit it archived when another lands during the pass', () => {
    const dir = repo('fresh\n');
    const tested = git(dir, 'rev-parse', 'HEAD');
    const bin = pnpm(join(dir, '.git', 'pnpm.log'), `git -C "${dir}" -c user.name=t -c user.email=t@t commit -q --allow-empty -m later`);
    const r = release(dir, bin, '--tag');
    expect(r.status, r.stderr).toBe(0);
    expect(git(dir, 'rev-parse', 'engine-v9.9.9^{commit}')).toBe(tested);
  });

  it('refuses to tag when the committed dist/ is not what the pass built', () => {
    const dir = repo('stale\n');
    const r = release(dir, pnpm(join(dir, '.git', 'pnpm.log')), '--tag');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('dist/x.js');
    expect(tags(dir)).toBe('');
  });

  it('refuses to tag when the committed dist/ holds a file the build no longer writes', () => {
    const dir = repo('fresh\n');
    writeFileSync(join(dir, 'dist', 'gone.js'), 'fresh\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'stale file');
    const r = release(dir, pnpm(join(dir, '.git', 'pnpm.log')), '--tag');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('gone.js');
    expect(tags(dir)).toBe('');
  });

  it.each(['2 skipped', '1 todo'])('refuses to tag when a package left a test unrun (%s), as a box suite does with no image', unrun => {
    const dir = repo('fresh\n');
    const r = release(dir, pnpm(join(dir, '.git', 'pnpm.log'), `if [ "$1" = test ]; then echo "      Tests  945 passed | ${unrun} (947)"; fi`), '--tag');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('tests not run');
    expect(tags(dir)).toBe('');
  });

  it('refuses to tag when a package\'s tests fail', () => {
    const dir = repo('fresh\n');
    const r = release(dir, pnpm(join(dir, '.git', 'pnpm.log'), 'if [ "$1" = test ]; then exit 1; fi'), '--tag');
    expect(r.status).not.toBe(0);
    expect(tags(dir)).toBe('');
  });

  it('refuses an empty argument before --tag, which would pass and never tag', () => {
    const dir = repo('fresh\n');
    const r = release(dir, pnpm(join(dir, '.git', 'pnpm.log')), '', '--tag');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('Usage: release.sh [--tag]');
  });

  it('refuses an unknown argument and a version already tagged before any pnpm runs', () => {
    const dir = repo('fresh\n');
    const log = join(dir, '.git', 'pnpm.log');
    const wrong = release(dir, pnpm(log), '--tags');
    expect(wrong.status).toBe(2);
    expect(wrong.stderr).toContain('Usage: release.sh [--tag]');
    git(dir, 'tag', 'engine-v9.9.9');
    const taken = release(dir, pnpm(log), '--tag');
    expect(taken.status).toBe(2);
    expect(taken.stderr).toContain('engine-v9.9.9 exists');
    expect(spawnSync('test', ['-e', log]).status).toBe(1);
  });
});
