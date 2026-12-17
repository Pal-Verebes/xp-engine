// Gate helpers shared by steps and parts: the failure text, the guarded gate run, the model tier, the usage row.
import { countedOf, dropUsageNoted, handoutOf, holdLogs, noteCounted, transcriptOf, usageNoted, workTree } from './artifacts.js';
import { judging } from './background.js';
import { callIds, usageAt } from './claude-code.js';
import { harnessOf } from './harness.js';
import { TIER } from './router.js';
import { appendUsageRow } from './usage.js';
import { git, gitList } from './commit.js';
import { PROJECT_DIR } from './own-harness.js';
import { pinnedOf } from './scratch.js';
import { boxTree, handOut, mirror } from './workspace.js';
import { fileText, isBoxDown } from './sandbox.js';
import { briefName, gateOf, outsideOf, type Check, type Gate, type Step, type Workflow } from './workflow.js';

// The way back from a halt, ending every halt of a unit that spent its tries or whose part failed; a deterministic step's halt is the short form (CONTRACT).
export const WAY_BACK = ': fix it in the checkout and start again; the gate is read first, on your files';

export const failText = (g: Gate): string => g.checks.filter(c => c.status === 'FAIL').map(c => `${c.id}: ${c.message}`).join('\n');

// `broken`: the mirror's failure (a link out of the project), judged as a bring-back's, the gate unrun; `box`: the box's tree, read before and after the gate where no other run shares the workspace; `before`: one tree read before several gates, each compared with it.
export interface PutBack { back: string[]; added: string[]; broken?: Check[]; box?: () => string | undefined; before?: string }
export const NOTHING_BACK: PutBack = { back: [], added: [] };
// Several gates in a row, each compared with the box's tree now: a file one gate leaves is new to the next.
export const fromNow = (put: PutBack): PutBack => ({ ...put, before: put.box?.() });

// Files added at or under the listed paths (a file HEAD lacks, or under a folder), staged or untracked, sorted; never deleted.
export function addedUnder(cwd: string, paths: string[]): string[] {
  if (!paths.length) return [];
  const staged = gitList(cwd, ['diff', '--name-only', '--diff-filter=A', 'HEAD', '--', ...paths]);
  const untracked = gitList(cwd, ['ls-files', '--others', '--exclude-standard', '--', ...paths]);
  return [...new Set([...staged, ...untracked])].sort();
}

// What governs the run from the checkout, no step's to change: .xp-engine/ (its harnesses and image run on the host) and the workflow's own list (its project file, its folder).
export const ownFiles = (w: Workflow, cwd: string): string[] => [PROJECT_DIR, ...w.dontChangeEver?.(cwd) ?? []];

// Pinned files HEAD has that the tree changed, restored in checkout and workspace; returns those and files added at listed paths.
export function putBack(w: Workflow, cwd: string): PutBack {
  // Prompts name only the workflow's list.
  const listed = [...ownFiles(w, cwd), ...pinnedOf(cwd)];
  const added = addedUnder(cwd, listed);
  const back = gitList(cwd, ['diff', '--name-only', '--diff-filter=a', 'HEAD', '--', ...listed]);
  if (back.length) { git(cwd, ['--literal-pathspecs', 'restore', '--source=HEAD', '--staged', '--worktree', '--', ...back]); handOut(w, cwd, true); }
  const broken = mirror(w, cwd);
  const box = (): string | undefined => boxTree(w, cwd);
  return broken.length ? { back, added, broken } : { back, added, box };
}

// The files of the work (tracked or brought back) a gate's box commands changed or removed (new files, ignored ones and `.xp/` aside) and no bring-back landed: a FAIL naming them.
function boxWrites(cwd: string, before: string | undefined, after: string | undefined): Check[] {
  if (!before || !after || before === after) return [];
  const apart = new Set(gitList(cwd, ['diff-tree', '-r', '--name-only', '--no-renames', after, workTree(cwd)]));
  const paths = gitList(cwd, ['diff-tree', '-r', '--name-only', '--no-renames', '--diff-filter=MDT', before, after]).filter(p => apart.has(p));
  return paths.length === 0 ? [] : [{ id: 'gate wrote', status: 'FAIL', message: `${paths.join(', ')} changed by the gate's command, which judges the work and never changes it: leave them as it wants them, or remove them from the work if they are its output` }];
}

// The unit's gate: added files always fail it, so do its box commands' writes, and a failing one names what was put back; a thrown error is a FAIL check, never a crash, but a box that could not start goes up as the world's; the engine's logs outlive whatever it ran.
export async function runGate(cwd: string, brief: string, unit: Step, put: PutBack = NOTHING_BACK): Promise<Gate> {
  const logsBack = holdLogs(cwd);
  try {
    if (put.broken?.length) return gateOf(put.broken);
    if (!unit.gate) throw new Error('no gate');
    const before = put.before ?? put.box?.();
    const judge = unit.gate;
    const gate = await judging(cwd, () => judge(cwd, brief));
    const extra = [
      ...boxWrites(cwd, before, put.box?.()),
      ...(put.added.length ? [{ id: 'put back', status: 'FAIL' as const, message: `${put.added.join(', ')} added under a path no step changes` }] : []),
      ...(!gate.pass && put.back.length ? [{ id: 'put back', status: 'FAIL' as const, message: `${put.back.join(', ')} changed; set back as committed` }] : []),
    ];
    return extra.length ? gateOf([...gate.checks, ...extra]) : gate;
  } catch (error) {
    if (isBoxDown(error)) throw error;
    return gateOf([{ id: 'gate', status: 'FAIL', message: String((error as Error).message ?? error) }]);
  } finally { logsBack(); }
}

// Attempts 1–3 on the unit's model, 4–6 on its escalation model; each defaults to its harness's, a missing escalation to the first tier's, which may be none.
export const modelFor = (unit: Step, attempt: number): string | undefined => {
  const { models } = harnessOf(unit.harness);
  return attempt < TIER ? unit.model ?? models.default : unit.escalation ?? models.escalation ?? unit.model ?? models.default;
};

// The label's noted transcript read into the ledger (on the host for agents outside the box), its calls counted at an earlier read left out, else the usage its harness noted, read once; neither, no row.
export function recordUsage(w: Workflow, cwd: string, brief: string, { label, pass }: { label: string; pass: boolean }): void {
  const transcript = transcriptOf(cwd, label);
  const text = transcript ? fileText(transcript, outsideOf(w, cwd) ? undefined : cwd) : undefined;
  const counted = countedOf(cwd, label);
  const usage = transcript ? usageAt(transcript, text, counted) : usageNoted(cwd, label);
  if (text !== undefined) noteCounted(cwd, label, [...new Set([...counted, ...callIds(text)])]);
  if (!transcript) dropUsageNoted(cwd, label);
  if (usage) appendUsageRow(cwd, { ts: new Date().toISOString(), brief: briefName(brief), step: label, status: pass ? 'PASS' : 'FAIL', ...usage });
}

// A halt reads the pending hand-out's agents' usage, whatever halted it: the next hand-out drops their transcripts unread.
export function keepUsage(w: Workflow, cwd: string, brief: string): void {
  for (const d of handoutOf(w, cwd)?.dispatched ?? []) recordUsage(w, cwd, brief, { label: d.label, pass: false });
}
