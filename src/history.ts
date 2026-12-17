// Gate history: the append-only audit log `.xp/.gate-history`, one row per gate run: `<ts> <label> <STATUS>[: <detail>]`.
import { join } from 'node:path';
import { addLine, haltRecorded, pendingHandout, read } from './artifacts.js';
import { lf } from './os.js';
import { TIER } from './router.js';
import { WORK_DIR, type Gate } from './workflow.js';

export const HISTORY = `${WORK_DIR}/.gate-history`;
const file = (cwd: string): string => join(cwd, HISTORY);

// A row's bound: what an agent or a person reads; the step line's own is `LINE` (`src/step.ts`).
export const ROW = 4000;

// A long text as its head and tail, the cut said: a command's output and every row's detail, so every halt and retry prompt, and the failure a Stop hook returns.
export const bounded = (text: string, max = ROW): string => (text.length > max ? `${text.slice(0, max * 2 / 3)}… (cut; ${text.length} characters) ${text.slice(-max * 4 / 15)}` : text);

// The one writer: the detail on one line whatever it holds (every break `rows` or `parseRow` would stop at), bounded before its tags; a HALT row the hand-out's record holds.
export function appendRow(cwd: string, label: string, status: 'PASS' | 'FAIL' | 'HALT', detail?: string): void {
  const flat = detail?.replace(/\s*[\r\n\u2028\u2029]\s*/g, ' | ') ?? '';
  const tags = (TAGS.exec(flat) as RegExpExecArray)[0];
  const tail = flat ? `: ${bounded(flat.slice(0, flat.length - tags.length))}${tags}` : '';
  const append = (): void => addLine(cwd, file(cwd), `${new Date().toISOString()} ${label} ${status}${tail}\n`);
  if (status === 'HALT') haltRecorded(cwd, append); else append();
}

// Every row in append order, never by its time (a wall clock can step back); a CRLF checkout of the log (Windows, core.autocrlf) reads the same.
export const rows = (cwd: string): string[] => lf(read(file(cwd))).split('\n').filter(Boolean);

// A failure's tree as its detail carries it: the work tree the try ended on.
export const treeTag = (tree: string): string => ` (tree ${tree})`;
// A gate failure's failed check ids as its detail carries them, before the tree, none for none; an id holds no `(`, `)` or `,` (`workflowCheck`'s names).
export const checksTag = (gate: Gate): string => {
  const ids = gate.checks.filter(c => c.status === 'FAIL').map(c => c.id);
  return ids.length ? ` (checks ${ids.join(', ')})` : '';
};
const TAGS = /(?: \(checks ([^(),]+(?:, [^(),]+)*)\))?(?: \(tree ([0-9a-f]+)\))?$/;

// A row's parts; `checks` is empty on a row with no check list (an older row, a crashed fallback).
export interface GateRow { ts: string; label: string; status: 'PASS' | 'FAIL' | 'HALT'; detail: string; checks: string[]; tree?: string }

// A row `<ts> <label> <STATUS>[: <detail>]` in its parts, the label the shortest followed by a status; null for any other line.
export function parseRow(row: string): GateRow | null {
  const m = /^(\S+) (.+?) (PASS|FAIL|HALT)(?:: (.*))?$/.exec(row);
  if (!m) return null;
  const detail = m[4] ?? '', [tags, checks, tree] = TAGS.exec(detail) as RegExpExecArray;
  return { ts: m[1], label: m[2], status: m[3] as GateRow['status'], detail: detail.slice(0, detail.length - tags.length), checks: checks ? checks.split(', ') : [], ...(tree ? { tree } : {}) };
}

// A HALT row, of any label.
export const isHalt = (row: string): boolean => parseRow(row)?.status === 'HALT';

// The row's parts when it belongs to the label, else null; a halt of any label belongs to every label.
function parse(row: string, label: string): GateRow | null {
  const p = parseRow(row);
  return p && (p.status === 'HALT' || p.label === label) ? p : null;
}

// The newest halt's time: every count and the token cap start after it.
export const lastHalt = (cwd: string): string | undefined => rows(cwd).map(parseRow).findLast(p => p?.status === 'HALT')?.ts;

// Trailing FAIL rows of the label, newest first, until a PASS or a halt of any label; other labels are skipped.
function trailing(cwd: string, label: string): GateRow[] {
  const out: GateRow[] = [];
  for (const row of rows(cwd).reverse()) {
    const p = parse(row, label);
    if (!p) continue;
    if (p.status !== 'FAIL') break;
    out.push(p);
  }
  return out;
}

export const trailingFailures = (cwd: string, label: string): string[] => trailing(cwd, label).map(f => f.detail);

// Tries: each run of trailing failures on one tree counts a try per three, but a failure on the tree the step started from counts two; an untagged failure is a run of its own. With `next`, the count after one more failure on that tree.
export function consecutiveFails(cwd: string, label: string, next?: string): number {
  const start = pendingHandout(cwd)?.tree;
  const worth = (t: string | undefined, run: number): number => t && t === start ? 2 * run : Math.ceil(run / 3);
  let tries = 0, run = 0, tree: string | undefined;
  const trees = trailing(cwd, label).map(f => f.tree);
  if (next) trees.unshift(next);
  for (const t of trees) {
    if (run && t && t === tree) { run++; continue; }
    tries += worth(tree, run);
    run = 1;
    tree = t;
  }
  return tries + worth(tree, run);
}

// The detail of a fallback's PASS row.
export const FALLBACK = 'fallback';

// The unit's round is its fallback's: its agents have spent two tiers, or this hand-out carries its fallback's PASS (its own last row, halts skipped), so the landing verify judges it in that round too.
export function fallbackDue(cwd: string, label: string): boolean {
  if (consecutiveFails(cwd, label) >= 2 * TIER) return true;
  if (!pendingHandout(cwd)?.passed.includes(label)) return false;
  const last = rows(cwd).map(parseRow).findLast(p => p?.label === label && p.status !== 'HALT');
  return last?.status === 'PASS' && last.detail === FALLBACK;
}

// The label's last rows are halts, and its row before them a failure: a halt ended its tries.
export function haltedLast(cwd: string, label: string): boolean {
  const mine = rows(cwd).reverse().map(r => parse(r, label)).filter(p => p);
  const before = mine.find(p => p?.status !== 'HALT');
  return mine[0]?.status === 'HALT' && before?.status === 'FAIL';
}

export const lastFailure = (cwd: string, label: string): string | undefined => trailingFailures(cwd, label)[0];
