import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers/temp-dir.js';
import { keepFiles, members, take } from '../src/take.js';

// One tar member as a runtime writes it: a 512-byte header (name, octal size, type), the data padded to 512.
function member(name: string, type: string, data = ''): Buffer {
  const head = Buffer.alloc(512);
  head.write(name.slice(0, 100), 0);
  head.write(Buffer.byteLength(data).toString(8).padStart(11, '0'), 124);
  head.write(type, 156);
  head.write('ustar', 257);
  const body = Buffer.alloc(Math.ceil(Buffer.byteLength(data) / 512) * 512);
  body.write(data);
  return Buffer.concat([head, body]);
}
const tarOf = (...parts: Buffer[]): Buffer => Buffer.concat([...parts, Buffer.alloc(1024)]);

describe('take: what leaves a box', () => {
  it('keeps the regular members, a device and a symlink without bytes: no folder, hard link or FIFO', () => {
    const tar = tarOf(member('p/', '5'), member('p/s.jsonl', '0', 'line\n'), member('p/l', '2'), member('p/h', '1'), member('p/f', '6'), member('p/d', '3'), member('p/old', '\0', 'v7\n'));
    expect(members(tar).map(([n, d]) => [n, d?.toString()])).toEqual([['p/s.jsonl', 'line\n'], ['p/l', undefined], ['p/d', undefined], ['p/old', 'v7\n']]);
  });

  it('reads the long names GNU and PAX tars carry', () => {
    const src = tempDir('xp-tar-src-');
    const deep = join('a'.repeat(120), 'b'.repeat(120));
    mkdirSync(join(src, deep), { recursive: true });
    writeFileSync(join(src, deep, 'x.jsonl'), 'deep\n');
    for (const format of ['gnu', 'pax']) {
      const tar = spawnSync('tar', ['-c', `--format=${format}`, '-C', src, '.'], { maxBuffer: 1 << 24 }).stdout;
      expect(members(tar).map(([n, d]) => [n, d?.toString()])).toEqual([[`./${deep}/x.jsonl`, 'deep\n']]);
    }
  });

  it('ends at a torn tail, keeping what was whole', () => {
    const whole = member('a.jsonl', '0', 'a\n');
    const torn = member('b.jsonl', '0', 'b'.repeat(2000)).subarray(0, 900);
    expect(members(Buffer.concat([whole, torn])).map(([n]) => n)).toEqual(['a.jsonl']);
  });

  it('stops at the file cap', () => {
    const tar = tarOf(...Array.from({ length: 5 }, (_, i) => member(`f${i}`, '0', 'x')));
    expect(members(tar, 3).map(([n]) => n)).toEqual(['f0', 'f1', 'f2']);
  });

  it('writes plain files under keep, mode 600, and nothing outside it: no absolute, dot-dot or empty part, a name taken twice kept once', () => {
    const root = tempDir('xp-keep-root-'), keep = join(root, 'keep');
    keepFiles(keep, [['./p/s.jsonl', Buffer.from('one')], ['../x', Buffer.from('out')], ['/abs', Buffer.from('abs')], ['p//e', Buffer.from('e')], ['p/./d', Buffer.from('d')], ['p/s.jsonl', Buffer.from('two')]]);
    expect(readdirSync(root)).toEqual(['keep']);
    expect(readFileSync(join(keep, 'p', 's.jsonl'), 'utf-8')).toBe('one');
    expect(lstatSync(join(keep, 'p', 's.jsonl')).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(keep, 'p'))).toEqual(['s.jsonl']);
  });

  it('makes no folder when nothing is kept, and never writes through a link already there', () => {
    const root = tempDir('xp-keep-root-');
    keepFiles(join(root, 'none'), [['../x', Buffer.from('x')]]);
    expect(existsSync(join(root, 'none'))).toBe(false);
    const keep = join(root, 'keep'), host = tempDir('xp-host-');
    mkdirSync(keep);
    symlinkSync(join(host, 'f'), join(keep, 'f'));
    keepFiles(keep, [['f', Buffer.from('box')]]);
    expect(existsSync(join(host, 'f'))).toBe(false);
  });

  it('says a runtime that could not run, or ran past its time, failed: never cut', () => {
    expect(take(join(tempDir('xp-none-'), 'no-runtime'), 'box', '/x', 1024)).toMatchObject({ cut: undefined, failed: true });
  });

  it('lists each symlink apart from the files, by its path and target, never followed, a long target whole', () => {
    const src = tempDir('xp-link-src-'), runtime = join(tempDir('xp-rt-'), 'runtime'), far = `${'x/'.repeat(80)}end`;
    writeFileSync(join(src, 'f'), 'f\n');
    symlinkSync('f', join(src, 'near'));
    symlinkSync(far, join(src, 'far'));
    for (const format of ['gnu', 'pax']) {
      writeFileSync(runtime, `#!/bin/sh\nexec tar --format=${format} -C "\${2#*:}" -c far near f\n`, { mode: 0o755 });
      expect(take(runtime, 'box', src, 1 << 20)).toEqual({ files: [['f', Buffer.from('f\n')]], links: [['far', far], ['near', 'f']], cut: undefined, failed: false });
    }
  });

  it('keeps a character device as a whiteout: its name, no data', () => {
    expect(members(tarOf(member('w', '3'), member('f', '0', 'x'))).map(([n, d]) => [n, d === null ? null : d.toString()])).toEqual([['w', null], ['f', 'x']]);
  });
});
