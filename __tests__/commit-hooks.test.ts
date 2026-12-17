import { describe, it, expect } from 'vitest';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repo } from './helpers/repo.js';
import { commitAll, gitList } from '../src/commit.js';

// The project's own git hooks in the checkout: one rewrites the staged file, one renames the commit, one refuses it.
function hooked(cwd: string): void {
  const hook = (name: string, body: string): void => { writeFileSync(join(cwd, '.git', 'hooks', name), `#!/bin/sh\n${body}\n`); chmodSync(join(cwd, '.git', 'hooks', name), 0o755); };
  hook('pre-commit', 'echo rewritten > out.txt && git add out.txt');
  hook('prepare-commit-msg', 'echo "chore: renamed" > "$1"');
  hook('commit-msg', 'exit 1');
  hook('post-commit', 'echo after > post.txt');
}

describe('the engine commit under the project\'s git hooks', () => {
  it('commits the tree its gate saw, under its own subject, and runs no hook', () => {
    const cwd = repo();
    hooked(cwd);
    writeFileSync(join(cwd, 'out.txt'), 'checked\n');
    commitAll(cwd, 'xp [01-x]: work');
    expect(git(cwd, 'log', '-1', '--format=%s')).toBe('xp [01-x]: work');
    expect(git(cwd, 'show', 'HEAD:out.txt')).toBe('checked');
    expect(readFileSync(join(cwd, 'out.txt'), 'utf-8')).toBe('checked\n');
    expect(git(cwd, 'status', '--porcelain')).toBe('');
  });
});

describe('git\'s errors', () => {
  it('name the subcommand, past the options before it', () => {
    const cwd = repo();
    expect(() => gitList(cwd, ['ls-tree', '-r', 'no-such-rev'])).toThrow(/^git ls-tree: /);
    expect(() => gitList(cwd, ['--git-dir', join(cwd, '.git'), '--work-tree', '.', 'ls-tree', 'no-such-rev'])).toThrow(/^git ls-tree: /);
  });
});
