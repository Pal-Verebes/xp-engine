import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { ROOT } from '../src/cli.js';

// Allowed reaches, one per line with its reason; printed on failure.
const ALLOWED = [
  'src/os.ts:14', // Git for Windows' layout: three levels above git's exec path is outside any checkout
];
const SKIPPED = new Set(['vendor', 'dist', 'node_modules', '.git']);

// Files under root as relative paths, without the skipped folders (a git archive has no repo to ask).
const filesUnder = (root: string, dir = ''): string[] => readdirSync(join(root, dir), { withFileTypes: true })
  .filter(e => !SKIPPED.has(e.name))
  .flatMap(e => (e.isDirectory() ? filesUnder(root, join(dir, e.name)) : [join(dir, e.name)]));

// Every `../` path in a file that resolves outside root, as "<rel>:<line>: <token>".
export function reachesOutside(root: string, allowed: string[]): string[] {
  const found: string[] = [];
  for (const rel of filesUnder(root)) {
    let text: string;
    try { text = readFileSync(join(root, rel), 'utf-8'); } catch { continue; }
    text.split('\n').forEach((line, i) => {
      // `../x` tokens, and `'..'` written as path segments (`join(dir, '..', '..')`), the chain climbing from the file's folder.
      const reaches = [...line.matchAll(/(?:\.\.\/)+[\w@.\-/]*/g)].map(m => m[0]);
      for (const m of line.matchAll(/(?:['"]\.\.['"],\s*)+/g)) reaches.push(m[0].match(/\.\./g)!.join('/'));
      for (const r of reaches) {
        const out = relative(root, resolve(root, dirname(rel), r));
        if (out.startsWith('..') && !allowed.includes(`${rel}:${i + 1}`)) found.push(`${rel}:${i + 1}: ${r}`);
      }
    });
  }
  return found;
}

// Names a shipped doc cannot resolve on its own: a bare `xp-engine/` path, spec sections; code comments unchecked.
const ELSEWHERE = /(?<![\w.\/-])xp-engine\/|§/i;

// Every line of a shipped Markdown file (tests aside) naming one, as "<rel>:<line>: <text>".
function namesElsewhere(root: string): string[] {
  return filesUnder(root).filter(rel => rel.endsWith('.md') && !rel.startsWith('__tests__'))
    .flatMap(rel => readFileSync(join(root, rel), 'utf-8').split('\n').flatMap((line, i) => (ELSEWHERE.test(line) ? [`${rel}:${i + 1}: ${line.match(ELSEWHERE)![0]}`] : [])));
}

describe('the engine folder stands alone', () => {
  it('reaches nothing outside the engine folder', () => {
    expect(reachesOutside(ROOT, ALLOWED), `allowed: ${ALLOWED.join(', ')}`).toEqual([]);
  });

  it('ships docs that name nothing outside it', () => {
    expect(namesElsewhere(ROOT)).toEqual([]);
  });
});
