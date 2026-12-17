import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');

describe('ARCHITECTURE.md names every source file', () => {
  it('holds each src file by name', () => {
    const text = readFileSync(join(ROOT, 'ARCHITECTURE.md'), 'utf-8');
    expect(readdirSync(join(ROOT, 'src')).filter(f => f.endsWith('.ts') && !text.includes(f))).toEqual([]);
  });
});
