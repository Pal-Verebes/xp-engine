// The suite isolated from the machine it runs on, and leaving nothing on it.
import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tempDir } from './helpers/temp-dir.js';

const ROOT = resolve(import.meta.dirname, '..');
const git = (cwd: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=v', '-c', 'user.email=v@v', ...args], { cwd, encoding: 'utf-8' }).trim();

// A machine hostile to a test: an exported GIT_DIR, a global config that signs with a failing gpg and ignores *.md, an XDG ignore of everything, a torn ~/.claude.json, no identity.
function hostile(): { env: NodeJS.ProcessEnv; victim: string } {
  const victim = tempDir('xp-victim-');
  writeFileSync(join(victim, 'keep.txt'), 'keep\n');
  git(victim, 'init', '-q');
  git(victim, 'add', '-A');
  git(victim, 'commit', '-q', '-m', 'the real project');
  const home = tempDir('xp-hostile-home-');
  writeFileSync(join(home, '.claude.json'), '{"oauthAccount": "torn\n');
  writeFileSync(join(home, 'ignore'), '*.md\n*.txt\n');
  writeFileSync(join(home, 'gitconfig'), `[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = false\n[core]\n\texcludesFile = ${join(home, 'ignore')}\n`);
  mkdirSync(join(home, '.config', 'git'), { recursive: true });
  writeFileSync(join(home, '.config', 'git', 'ignore'), '*\n');
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), GIT_CONFIG_GLOBAL: join(home, 'gitconfig'), GIT_DIR: join(victim, '.git'), CI: 'false' };
  for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_CONFIG_NOSYSTEM', 'EMAIL']) delete env[k];
  return { env, victim };
}

describe('the test setup', () => {
  it('keeps a test file green and the machine untouched, whatever the machine exports', () => {
    const { env, victim } = hostile();
    const head = git(victim, 'rev-parse', 'HEAD');
    const tmp = tempDir('xp-tmp-');
    const r = spawnSync(join(ROOT, 'node_modules', '.bin', 'vitest'), ['run', '__tests__/router.test.ts', '__tests__/agent-check.test.ts'], { cwd: ROOT, env: { ...env, TMPDIR: tmp }, encoding: 'utf-8' });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(git(victim, 'rev-parse', 'HEAD')).toBe(head);
    // A fake box's cache stays: the engine lays its workspace's .git read-only.
    expect(readdirSync(tmp).filter(f => f.startsWith('xp-') && !f.startsWith('xp-cache-'))).toEqual([]);
  }, 120_000);
});
