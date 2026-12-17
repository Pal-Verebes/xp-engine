// A harness's life in the box's home: what it copies in from the human's, what it moves out at a land.
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// The entries of a folder; none when it is missing.
export const entriesIn = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);

// The folders in a folder, never a link (the box may plant one pointing at the host's); none when it is missing.
export const dirsIn = (dir: string): string[] => entriesIn(dir).filter(f => lstatSync(join(dir, f)).isDirectory()).map(f => join(dir, f));

// The human's home-relative files or folders copied into the box's home, each that exists, a link as what it points at; inside a folder a link is followed only to a file (a linked folder, which may loop or lead into a login's folder, and a dangling link are skipped).
export function copyIn(dir: string, files: string[]): void {
  for (const f of files.filter(f => existsSync(join(homedir(), f)))) {
    const top = join(homedir(), f);
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    cpSync(top, join(dir, f), { recursive: true, dereference: true, filter: from => from === top || !lstatSync(from).isSymbolicLink() || !!statSync(from, { throwIfNoEntry: false })?.isFile() });
  }
}

// A real folder or file moved to `to`; a link, a missing one or any error deletes it instead, so a land never fails on a move.
export function moveOrDrop(from: string, to: string): void {
  try {
    const s = lstatSync(from);
    if (!s.isDirectory() && !s.isFile()) throw new Error(`${from}: not a folder or file`);
    mkdirSync(dirname(to), { recursive: true });
    renameSync(from, to);
  } catch { rmSync(from, { recursive: true, force: true }); }
}
