// The operating system's differences, named here only: the shell, PATH, executables, sh quoting, git's paths and line endings.
import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { delimiter, join, resolve, sep } from 'node:path';

let gitSh: string | undefined;

// /bin/sh on POSIX (as Node's `shell: true`); on Windows Git for Windows' sh, found from git's own install (`<root>/mingw64/libexec/git-core`), looked up once.
export function shell(): string {
  if (process.platform !== 'win32') return '/bin/sh';
  if (gitSh) return gitSh;
  let exec: string;
  try { exec = execFileSync('git', ['--exec-path'], { encoding: 'utf-8' }).trim(); } catch { throw new Error('Git for Windows not found: workflow commands run in its sh'); }
  const sh = join(resolve(exec, '../../..'), 'bin', 'sh.exe');
  if (!existsSync(sh)) throw new Error(`${sh} not found: workflow commands run in Git for Windows' sh`);
  gitSh = sh;
  return gitSh;
}

// The environment with dir first on PATH, under the name it already has (Windows spells it Path).
export function withPath(env: NodeJS.ProcessEnv, dir: string): NodeJS.ProcessEnv {
  const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...env, [key]: `${dir}${delimiter}${env[key] ?? ''}` };
}

// A file the shell can run; a dangling link is none; Windows has no mode bits, and Git's sh runs a script by its shebang.
export function executable(path: string): boolean {
  try { return (statSync(path).mode & 0o111) !== 0 || process.platform === 'win32'; } catch { return false; }
}

// A command found on PATH (Windows names it with .exe).
export const onPath = (name: string): boolean =>
  (process.env.PATH ?? '').split(delimiter).some(d => executable(join(d, process.platform === 'win32' ? `${name}.exe` : name)));

// A path with `/` between its parts, as git, sh and the human write it on every system.
export const posixPath = (path: string): string => path.split(sep).join('/');

// A text with git's line endings: a Windows checkout's CRLF (core.autocrlf) read as LF.
export const lf = (text: string): string => text.replace(/\r\n/g, '\n');

// Arguments as one sh command line, each single-quoted: Git's sh on Windows re-reads a bare argument from the Windows command line (globs it, drops its quotes), never a quoted one.
export const shQuote = (argv: string[]): string => argv.map(a => `'${a.replace(/'/g, "'\\''")}'`).join(' ');
