import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { lf, posixPath, shell, shQuote, withPath } from '../src/os.js';
import { tempDir } from './helpers/temp-dir.js';

describe('the shell', () => {
  it('runs a POSIX command line and an extensionless script found on PATH', () => {
    const bin = join(tempDir('xp-engine-os-'), 'gates');
    mkdirSync(bin);
    writeFileSync(join(bin, 'hello'), '#!/bin/sh\necho "hi $1"\n', { mode: 0o755 });
    const r = spawnSync('test -d . && hello there | tr a-z A-Z', { shell: shell(), encoding: 'utf-8', env: withPath(process.env, bin) });
    expect(r.stdout.trim()).toBe('HI THERE');
  });
});

describe('shQuote', () => {
  it('hands every argument to the command exactly, none globbed, expanded or unquoted', () => {
    const args = ["'x'", "it's", '*.md', '$HOME', '%PATH%', 'a"b', '{"k":"\\"v\\" w"}', 'C:\\p\\x', 'trail\\', '', 'x\ny', 'src/[id].ts', '!x', '^&|<>'];
    const r = spawnSync(shell(), ['-c', shQuote(['node', '-e', 'console.log(JSON.stringify(process.argv.slice(1)))', ...args])], { encoding: 'utf-8' });
    expect(JSON.parse(r.stdout)).toEqual(args);
  });
});

describe('withPath', () => {
  it('puts the folder first under the name the environment already uses', () => {
    expect(withPath({ Path: 'a' }, 'g')).toEqual({ Path: `g${delimiter}a` });
    expect(withPath({ PATH: 'a', HOME: 'h' }, 'g')).toEqual({ PATH: `g${delimiter}a`, HOME: 'h' });
  });

  it('starts a PATH when there is none', () => {
    expect(withPath({}, 'g')).toEqual({ PATH: `g${delimiter}` });
  });
});

describe('posixPath and lf', () => {
  it('writes a path with / and a text with LF on every system', () => {
    expect(posixPath(join('a', 'b', 'c.md'))).toBe('a/b/c.md');
    expect(lf('a\r\nb\nc\r\n')).toBe('a\nb\nc\n');
  });
});

// The platform is named in os.ts only: every other module is the same code on every system.
const SRC = join(import.meta.dirname, '../src');
describe('the platform is named in os.ts only', () => {
  it.each(readdirSync(SRC).filter(f => f !== 'os.ts').map(f => [f]))('%s', (file) => {
    expect(readFileSync(join(SRC, file), 'utf-8')).not.toMatch(/process\.platform|'win32'|split\(sep\)/);
  });
});
