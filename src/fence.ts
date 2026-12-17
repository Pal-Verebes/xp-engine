// The fence of an agent without a shell: its step's paths written beside its prompt file, and the plugin's hook refusing its tools every other one, links followed.
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { checkoutOf, workTree } from './artifacts.js';
import { posixPath } from './os.js';
import { fenceDir, isCopy, scratchPath } from './scratch.js';
import { briefName, type Fence } from './workflow.js';

const fenceFile = (prompt: string): string => `${prompt}.fence`;
// The hook's mark that this hand-out's agent works behind it.
const stoodFile = (prompt: string): string => `${prompt}.fenced`;

// A hand-out's fence, absolute under the real checkout, no agent behind it yet. A listed path that is itself a link stays as written: what it leads to is closed.
// The brief is open to reading; it and `keep`, what no step changes, are refused to writing whatever a fence opens. Only in a run's own copy may the whole project be open.
export function layFence(prompt: string, cwd: string, brief: string, { fence, keep }: { fence: Fence; keep: string[] }): string {
  const root = realpathSync(cwd);
  const at = (paths: string[]): string[] => paths.map(p => resolve(root, p.replaceAll('$BRIEF_NAME', briefName(brief))));
  const own = join(root, relative(cwd, brief));
  const open = { reads: [...at(fence.reads), own], writes: at(fence.writes) };
  const wide = open.writes.map(p => posixPath(relative(root, p))).find(rel => (rel === '' ? !isCopy(cwd) : rel.split('/').some(part => part.startsWith('.'))));
  if (wide !== undefined) throw new Error(`"writes" opens ${wide || 'the whole project'}: name files or folders within it, none hidden`);
  rmSync(stoodFile(prompt), { force: true });
  writeFileSync(fenceFile(prompt), JSON.stringify({ ...open, keep: [...at(keep), own], tree: workTree(cwd) }));
  return `=== TASK ===\nYour project directory is ${posixPath(cwd)}: every path you give a tool is absolute.\nYou may read: ${[...open.reads, ...open.writes].join(', ')}\nYou may write: ${open.writes.join(', ')}\nEvery other path is refused; give Grep a \`path\` among these.\nYou run no command: when you stop, the engine runs the checks on your files and, when one fails, gives you its output to repair.\n============\n\n`;
}

// Handed out behind a fence no hook stood at: what that agent read and wrote, nobody held.
export const unfenced = (prompt: string): boolean => existsSync(fenceFile(prompt)) && !existsSync(stoodFile(prompt));
// Whether the work tree still is what that hand-out found: nobody wrote, so its agent never started, or only read.
export const untouched = (prompt: string, cwd: string): boolean => (JSON.parse(readFileSync(fenceFile(prompt), 'utf-8')) as { tree?: string }).tree === workTree(cwd);

// A path where its links end; of one not there yet, its nearest folder's, the rest as written.
function real(path: string): string {
  if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync(path);
  return join(real(dirname(path)), basename(path));
}
// Under a listed path with nothing hidden on the way: a dot file or dot folder is closed, `.git` among them.
const under = (roots: string[], path: string): boolean => roots.some(r => path === r || (path.startsWith(r + sep) && !path.slice(r.length).includes(`${sep}.`)));
// A folder a search would read hidden files in.
const holdsHidden = (dir: string): boolean => readdirSync(dir, { withFileTypes: true }).some(f => f.name.startsWith('.') || (f.isDirectory() && holdsHidden(join(dir, f.name))));

// `agent`: the id of the one that calls.
export interface ToolCall { agent: string; cwd: string; tool_name: string; tool_input: Record<string, unknown> }
const PATH_OF: Record<string, string> = { Read: 'file_path', Edit: 'file_path', Grep: 'path' };
// The task file an agent is bound to.
const boundFile = (e: ToolCall): string => join(fenceDir(), encodeURIComponent(e.agent));

// Where the path a call is about ends; a call that names none throws.
function pathOf(e: ToolCall): string {
  const key = PATH_OF[e.tool_name];
  const path = key && (e.tool_input[key] ?? (key === 'path' ? e.cwd : undefined));
  if (typeof path !== 'string' || path.startsWith('~')) throw new Error(`${e.tool_name}: not a tool of yours, or no path named`);
  return real(resolve(e.cwd, path));
}

// An agent's first call names its task file, whose fence holds it from then on.
function bind(e: ToolCall, at: string): string | null {
  if (e.tool_name !== 'Read' || !existsSync(fenceFile(at))) return 'read your task file first';
  writeFileSync(boundFile(e), at, { flag: 'wx' });
  // In the box the prompts are read-only, and the box is the wall.
  try { writeFileSync(stoodFile(at), ''); } catch { /* unmarked: outside a box its step halts */ }
  return null;
}

// Why a fenced agent's tool call is refused, or null; whatever throws here is a refusal too.
export function fenceProblem(e: ToolCall): string | null {
  const at = pathOf(e);
  if (!existsSync(boundFile(e))) return bind(e, at);
  const prompt = readFileSync(boundFile(e), 'utf-8');
  const { reads, writes, keep } = JSON.parse(readFileSync(fenceFile(prompt), 'utf-8')) as Fence & { keep: string[] };
  if (e.tool_name === 'Read' && at === prompt) return null;
  const open = e.tool_name === 'Edit' ? writes : [...reads, ...writes];
  if (!under(open, at)) return `${at}: closed to you; open: ${open.join(', ')}`;
  if (e.tool_name === 'Edit') {
    if (under(keep, at)) return `${at}: no step changes it`;
    // A name a command would read as an option is no name for a file.
    return /^-|\p{C}/u.test(basename(at)) ? `${at}: a file's name starts with no dash and holds no control character` : null;
  }
  return e.tool_name === 'Grep' && statSync(at).isDirectory() && holdsHidden(at) ? `${at}: hidden files lie in it: search a folder or file further down` : null;
}

// Whether the hook answers the person's question for a call the fence let through: on a file of the run's own copy, or on its task file, the engine's own; a copy swapped for a link is none.
export function ownCopy(e: ToolCall): boolean {
  const prompt = readFileSync(boundFile(e), 'utf-8'), copy = checkoutOf(prompt), at = pathOf(e);
  if (!isCopy(copy) || real(copy) !== copy || dirname(prompt) !== real(join(scratchPath(copy), 'prompts'))) return false;
  return at === prompt || under([copy], at);
}
