// The mark "accepted on this computer, for exactly these files": a workflow's and those of .xp-engine/, for one project, kept outside it; without it nothing of the project's runs.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { readSpec } from './folder.js';
import { shQuote } from './os.js';
import { PROJECT_DIR } from './own-harness.js';
import { ENGINE_ROOT, sandboxSwitch, stockSandbox } from './sandbox.js';

// The project's real path, and the workflow's folder from there, absolute for one outside it.
export interface Project { open: string; flow: string }
export const projectOf = (cwd: string, dir: string): Project => {
  // Called from inside its own workflows folder: the project is the folder that holds it.
  const real = fs.realpathSync(cwd);
  let up = real;
  while (basename(up) !== PROJECT_DIR && dirname(up) !== up) up = dirname(up);
  const open = basename(up) === PROJECT_DIR ? dirname(up) : real, flow = relative(open, resolve(cwd, dir));
  return { open, flow: flow.startsWith('..') ? resolve(dir) : flow };
};
// Where a project keeps its workflows, each found by its folder's name.
export const WORKFLOWS = `${PROJECT_DIR}/workflows`;
export const shipped = (flow: string): boolean => dirname(flow) === join(ENGINE_ROOT, 'folders');

export const within = (dir: string, f: string): boolean => f === dir || f.startsWith(dir === sep ? dir : dir + sep);
export const statOf = (f: string): fs.Stats | undefined => fs.lstatSync(f, { throwIfNoEntry: false });
export const walk = (dir: string, sub: string): string[] => fs.readdirSync(resolve(dir, sub), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(dir, join(sub, e.name)) : [join(sub, e.name)]));

// The workflow and what equips its container, no other workflow beside it; `telling`: what would tell a run its answer.
export const telling = (flow: string): string[] => ['design.md', 'cases.json', 'cases'].map(f => join(flow, f));
export const governs = ({ open, flow }: Project): string[] =>
  [...new Set([...(shipped(flow) ? [] : [flow]), PROJECT_DIR].filter(d => statOf(resolve(open, d))).flatMap(d => walk(open, d)))].filter(f => within(flow, f) || !within(WORKFLOWS, f));

const sha = (x: string | Buffer): string => createHash('sha256').update(x).digest('hex');
// These files by name, exec bit and bytes, read under `root` (the project, or a copy of it); a link is refused: what it leads to is not among them.
function idOf(p: Project, root: string): string {
  const files = governs({ ...p, open: root }).filter(f => !telling(p.flow).some(t => within(t, f))).sort().map(f => {
    const s = fs.lstatSync(resolve(root, f));
    if (!s.isFile()) throw new Error(`${f}: a link, or no plain file: a workflow holds plain files only`);
    return [f, Boolean(s.mode & 0o100), sha(fs.readFileSync(resolve(root, f)))];
  });
  return sha(JSON.stringify([p.open, p.flow, files]));
}
// A mark's file; one inside the project would be the project's to write.
function markOf({ open }: Project, id: string): string {
  const dir = join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'xp/made');
  fs.mkdirSync(dir, { recursive: true });
  if (within(open, fs.realpathSync(dir))) throw new Error(`${dir} lies in the project: nothing accepted is noted there`);
  return join(dir, id);
}

// `mark`: the person accepts the files as they stand.
export function mark(p: Project): string {
  fs.writeFileSync(markOf(p, idOf(p, p.open)), '');
  return `accepted on this computer: ${p.flow}\n`;
}

// Throws unless what would run was accepted; what the engine ships, in a project without an .xp-engine/, needs no mark.
export function accepted(p: Project, root = p.open): void {
  if (!governs(p).length || fs.existsSync(markOf(p, idOf(p, root)))) return;
  const boxed = sandboxSwitch(readSpec(resolve(p.open, p.flow)).sandbox, stockSandbox(ENGINE_ROOT)), harnesses = `${PROJECT_DIR}/harnesses`;
  const where = boxed ? `in a container${statOf(join(p.open, harnesses)) ? `, what lies in ${harnesses}/ on this computer` : ''}` : 'on this computer, with your rights';
  throw new Error(`${p.flow} was not accepted on this computer, or it or ${PROJECT_DIR}/ changed since: nothing was started. Its commands, and the project's own that they call, run ${where}. Once the person has said yes to it: ${shQuote([join(ENGINE_ROOT, 'bin/xp-engine'), p.flow])} mark`);
}
