// What leaves a box: one size-capped `cp <box>:<path> -` stream, its regular members (a symlink by name and target only), written by the host into a folder no box mounts.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// A member's name and bytes; a character device (an overlay's whiteout) has no bytes.
export type Member = [name: string, data: Buffer | null];

// A NUL-ended field.
const field = (b: Buffer, at: number, n: number): string => { const s = b.subarray(at, at + n); const z = s.indexOf(0); return s.subarray(0, z < 0 ? n : z).toString(); };

// A PAX header's records.
function pax(b: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  for (let at = 0; at < b.length;) {
    const sp = b.indexOf(32, at), len = Number(b.subarray(at, sp).toString());
    if (sp < 0 || !(len > 0)) break;
    const [k, v] = b.subarray(sp + 1, at + len - 1).toString().split(/=(.*)/s);
    out[k] = v;
    at += len;
  }
  return out;
}

// The member types kept: a regular file (old and new spelling) with its bytes, a character device by its name, a symlink by its name and target.
const KEPT: Record<string, 'file' | 'device' | 'link'> = { '0': 'file', '\0': 'file', '2': 'link', '3': 'device' };
// GNU's long-name headers, by the PAX record each stands for.
const LONG: Record<string, string> = { L: 'path', K: 'linkpath' };

// The regular members of a tar, its character devices' names and its symlinks (`target` empty for any other), up to `maxFiles`, with GNU and PAX long names; a torn tail or a header it cannot read ends it, keeping what was whole.
export function members(tar: Buffer, maxFiles = 5000): [...Member, target: string][] {
  const out: [...Member, target: string][] = [];
  let long: Record<string, string> = {};
  for (let at = 0; at + 512 <= tar.length && out.length < maxFiles;) {
    const name = field(tar, at, 100);
    if (!name) break;
    const size = parseInt(field(tar, at + 124, 12).trim() || '0', 8), type = String.fromCharCode(tar[at + 156]);
    const body = at + 512;
    if (!Number.isFinite(size) || body + size > tar.length) break;
    const data = tar.subarray(body, body + size);
    if (type === 'x') Object.assign(long, pax(data));
    else if (LONG[type]) long[LONG[type]] = field(data, 0, size);
    else if (type !== 'g') {
      const kept = KEPT[type];
      if (kept) out.push([long.path ?? [field(tar, at + 345, 155), name].filter(Boolean).join('/'), kept === 'file' ? data : null, long.linkpath ?? field(tar, at + 157, 100)]);
      long = {};
    }
    at = body + Math.ceil(size / 512) * 512;
  }
  return out;
}

// A member's name as plain parts under the keep folder: none empty, `.`, `..` or too long; else none.
function plain(name: string): string[] | undefined {
  const parts = name.replace(/^(\.\/)+/, '').split('/');
  return parts.every(p => p && p !== '.' && p !== '..' && p.length < 256 && !p.includes('\0')) ? parts : undefined;
}

// Each regular member written as a new file under `keep` (made for the first), mode 600, never through a name already there.
export function keepFiles(keep: string, files: Member[]): void {
  for (const [name, data] of files) {
    const parts = plain(name);
    if (!parts || !data) continue;
    const to = join(keep, ...parts);
    try { mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, data, { flag: 'wx', mode: 0o600 }); } catch { /* a name taken twice, or a file where a folder belongs */ }
  }
}

// The most members a take keeps.
const MAX_FILES = 5000;
// A cap in words.
const capText = (bytes: number): string => (bytes >= 1024 ** 2 ? `${bytes / 1024 ** 2} MB` : `${bytes / 1024} KB`);

// A path in a box as its members, at most `cap` bytes and 5,000 members within a minute; `cut` names the cap that ended it, `failed` that the runtime could not answer; a symlink is in `links` alone, its target never followed.
export function take(runtime: string, box: string, path: string, cap: number): { files: Member[]; links: [name: string, target: string][]; cut?: string; failed: boolean } {
  const r = spawnSync(runtime, ['cp', `${box}:${path}`, '-'], { maxBuffer: cap, timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'] });
  const bytes = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS';
  const all = members(r.stdout ?? Buffer.alloc(0), MAX_FILES + 1);
  const cut = bytes ? capText(cap) : all.length > MAX_FILES ? `${MAX_FILES} files` : undefined;
  const kept = all.slice(0, MAX_FILES);
  const files = kept.filter(([, , target]) => !target).map(([name, data]): Member => [name, data]);
  const links = kept.filter(([, , target]) => target).map(([name, , target]): [string, string] => [name, target]);
  return { files, links, cut, failed: !bytes && (Boolean(r.error) || r.status !== 0) };
}
