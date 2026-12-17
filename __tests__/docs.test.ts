import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const DOCS = ['.', 'skeleton'].flatMap(d => readdirSync(join(ROOT, d)).filter(f => f.endsWith('.md')).map(f => join(d, f)));
// Relative link targets; anchors and URLs aside.
const links = (text: string): string[] =>
  [...text.matchAll(/\]\(([^)\s]+)\)/g)].map(m => m[1].split('#')[0]).filter(t => t && !/^[a-z]+:/.test(t));

describe('the docs link to files that exist', () => {
  it.each(DOCS.map(f => [f]))('every relative link in %s resolves', f => {
    const dir = dirname(join(ROOT, f));
    expect(links(readFileSync(join(ROOT, f), 'utf-8')).filter(t => !existsSync(resolve(dir, t)))).toEqual([]);
  });
});
