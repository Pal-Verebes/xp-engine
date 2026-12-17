import { describe, it, expect } from 'vitest';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repo } from './helpers/repo.js';
import { commitAll } from '../src/commit.js';
import { treeId } from '../src/artifacts.js';
import { PROJECT_DIR, uncommitted } from '../src/own-harness.js';

// A project ignoring every dot path (`.gitignore`: `.*`), committed.
function dotIgnoring(): string {
  const cwd = repo();
  writeFileSync(join(cwd, '.gitignore'), '.*\n');
  git(cwd, 'add', '-f', '.gitignore');
  git(cwd, 'commit', '-q', '-m', 'ignore dot paths');
  return cwd;
}
const put = (cwd: string, rel: string, text = 'x\n'): void => { mkdirSync(join(cwd, rel, '..'), { recursive: true }); writeFileSync(join(cwd, rel), text); };

describe('a path the engine or the workflow owns, under a project that ignores it', () => {
  it('commits the owned paths whatever the project ignores, each by its own ignores; the project\'s own paths follow the project', () => {
    const cwd = dotIgnoring();
    put(cwd, 'pkg/.claude-plugin/plugin.json', '{}\n');
    put(cwd, 'pkg/.gitignore', 'node_modules/\n');
    put(cwd, 'pkg/node_modules/x/a.js');
    put(cwd, 'pkg/src/w.ts');
    put(cwd, '.xp/usage.tsv');
    put(cwd, '.xp/.gate-history');
    put(cwd, '.env', 'SECRET=1\n');
    commitAll(cwd, 'w [01-x]: approve', { owns: () => ['pkg'] });
    const head = git(cwd, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n');
    expect(head).toEqual(expect.arrayContaining(['pkg/.claude-plugin/plugin.json', 'pkg/.gitignore', 'pkg/src/w.ts', '.xp/usage.tsv', '.xp/.gate-history']));
    expect(head.filter(f => f.includes('node_modules') || f === '.env')).toEqual([]);
  });

  it('reads the tree a commit would make: the work dir in, whatever the project ignores, the audit log out', () => {
    const cwd = dotIgnoring();
    put(cwd, '.xp/usage.tsv');
    put(cwd, '.xp/.gate-history');
    const tree = treeId(cwd);
    expect(git(cwd, 'ls-tree', '-r', '--name-only', tree)).toContain('.xp/usage.tsv');
    expect(git(cwd, 'ls-tree', '-r', '--name-only', tree)).not.toContain('gate-history');
    commitAll(cwd, 'w [01-x]: s');
    expect(git(cwd, 'ls-tree', '-r', '--name-only', 'HEAD')).toContain('.xp/usage.tsv');
  });

  it('lands past an owned folder that is a link or holds a nested repository: neither is staged', () => {
    const cwd = dotIgnoring();
    const outside = repo();
    put(outside, '.secret');
    symlinkSync(outside, join(cwd, 'linked'));
    put(cwd, 'pkg/.inner/.keep');
    git(join(cwd, 'pkg', '.inner'), 'init', '-q');
    put(cwd, 'pkg/.claude-plugin/plugin.json', '{}\n');
    commitAll(cwd, 'w [01-x]: s', { owns: () => ['linked', 'pkg'] });
    const head = git(cwd, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n');
    expect(head).toContain('pkg/.claude-plugin/plugin.json');
    expect(head.filter(f => f.startsWith('linked/') || f.startsWith('pkg/.inner'))).toEqual([]);
  });

  it('says a file of .xp-engine/ the engine reads and the project ignores is not committed; other ignored files there are the human\'s', () => {
    const cwd = dotIgnoring();
    put(cwd, '.xp-engine/sandbox/Containerfile', 'ARG BASE\nFROM ${BASE}\n');
    put(cwd, '.xp-engine/harnesses/mine.mjs', 'export default {};\n');
    put(cwd, '.xp-engine/.DS_Store');
    put(cwd, '.xp-engine/sandbox/.Containerfile.swp');
    expect(uncommitted(cwd, [PROJECT_DIR])).toEqual(['.xp-engine/harnesses/mine.mjs', '.xp-engine/sandbox/Containerfile']);
  });
});
