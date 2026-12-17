import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const SHIPPED = ['src', 'agents', 'workflows', 'hooks', 'bin', 'folders', 'dist', 'scripts', 'skills',
  'skeleton/src', 'skeleton/agents', 'skeleton/dist'];
const HOME = /\/(home|Users)\/[A-Za-z]|\/root\//;

const files = (dir: string): string[] => readdirSync(dir).flatMap(n => {
  const p = join(dir, n);
  return n === 'node_modules' ? [] : statSync(p).isDirectory() ? files(p) : [p];
});

describe('the shipped trees', () => {
  it('name no home directory', () => {
    const hits = SHIPPED.filter(d => existsSync(join(ROOT, d))).flatMap(d => files(join(ROOT, d)))
      .filter(f => HOME.test(readFileSync(f, 'utf-8'))).map(f => f.slice(ROOT.length + 1));
    expect(hits).toEqual([]);
  });
});
