// A workflow folder and a project on disk, for the folder tests.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { git } from './repo.js';
import { tempDir } from './temp-dir.js';

// workflow.json, prompt files, and executable gates.
export function folder(spec: object, files: Record<string, string> = {}): string {
  const dir = tempDir('xp-engine-folder-');
  writeFileSync(join(dir, 'workflow.json'), JSON.stringify(spec));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text, { mode: rel.startsWith('gates/') ? 0o755 : 0o644 });
  }
  return dir;
}

// A git repo with briefs/01-hi.md committed; the prefix may hold a space.
export function project(prefix = 'xp-engine-project-'): string {
  const cwd = tempDir(prefix);
  git(cwd, 'init', '-q');
  mkdirSync(join(cwd, 'briefs'));
  writeFileSync(join(cwd, 'briefs', '01-hi.md'), '# Hi\n\n## Ask\nSay hi.\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', 'briefs');
  return cwd;
}

export const subjects = (cwd: string): string => git(cwd, 'log', '--format=%s');

export const HI = {
  name: 'hi', briefs: 'briefs',
  steps: [
    { name: 'check', gate: 'test -s "$BRIEF"' },
    { name: 'draft', prompt: 'prompts/draft.md', gate: 'has-answer', fallback: 'echo fallback > "$BRIEF_NAME.answer.md"' },
    { name: 'archive', gate: 'mkdir -p done && mv "$BRIEF" "$BRIEF_NAME.answer.md" done/' },
  ],
};

export const HI_FILES = {
  'prompts/draft.md': 'Write the answer.\n',
  'gates/has-answer': '#!/bin/sh\ntest -s "$BRIEF_NAME.answer.md" || { echo "answer: $BRIEF_NAME.answer.md missing"; exit 1; }\n',
};
