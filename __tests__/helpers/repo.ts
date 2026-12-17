import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './temp-dir.js';

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', [...args], { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// A temp git repo with one commit and a brief at brief/01-x.md (the toy workflows' input); `commit` adds a subject-only commit for router tests.
export function repo(cwd = tempDir('xp-repo-')): string {
  git(cwd, 'init', '-q');
  mkdirSync(join(cwd, 'brief'));
  writeFileSync(join(cwd, 'brief', '01-x.md'), '# x\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', 'base');
  return cwd;
}

export const commit = (cwd: string, subject: string): void => { git(cwd, 'commit', '-q', '--allow-empty', '-m', subject); };

// The toy brief brief/01-x.md until its last step's commit lands, then none: as an archive leaves it.
export const toyBrief = (last: string) => (cwd: string): string | null =>
  git(cwd, 'log', '--format=%s').split('\n').includes(`xp [01-x]: ${last}`) ? null : join(cwd, 'brief', '01-x.md');

// The checkout with its work tree changed: a try after it counts on its own.
let edits = 0;
export function edited(cwd: string): string {
  writeFileSync(join(cwd, 'try.txt'), `${++edits}\n`);
  return cwd;
}
