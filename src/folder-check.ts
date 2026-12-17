// `xp-engine <folder> check`: the library's shape checks, the folder's own (prompts present, gates executable, harnesses known), then trust: every agent gate red on the project's tree as it is; nothing driven, nothing committed.
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { folderWorkflow, readSpec, type FolderOptions, type FolderSpec } from './folder.js';
import { failText, runGate } from './gate.js';
import { harnesses } from './harness.js';
import { bounded } from './history.js';
import { isBoxDown } from './sandbox.js';
import { executable } from './os.js';
import { shapeChecks, units } from './workflow-check.js';
import { check, type Check, type Workflow } from './workflow.js';


// The folder's own files and names, against its workflow.json.
function filesChecks(dir: string, spec: FolderSpec): Check[] {
  const all = spec.steps.flatMap(s => [s, ...(s.parts ?? [])]);
  const missing = all.filter(s => s.prompt !== undefined && !existsSync(join(dir, s.prompt))).map(s => s.prompt);
  const gates = existsSync(join(dir, 'gates')) ? readdirSync(join(dir, 'gates')) : [];
  const idle = gates.filter(g => !executable(join(dir, 'gates', g)));
  const names = harnesses().map(h => h.name);
  const unknown = all.filter(s => s.harness !== undefined && !names.includes(s.harness)).map(s => `${s.name}: ${s.harness}`);
  return [
    check('prompts', missing.length ? `missing: ${missing.join(', ')}` : null),
    check('gates', idle.length ? `not executable: ${idle.join(', ')}` : null),
    check('harness', unknown.length ? `unknown: ${unknown.join(', ')}; one of ${names.join(', ')}` : null),
  ];
}

// Each agent step's and part's gate on the tree as it is, a red one with its words: a pass verifies nothing, unless a fallback makes a passing tree the known-good path.
async function trustChecks(w: Workflow, cwd: string): Promise<Check[]> {
  const brief = w.brief(cwd) ?? '';
  const out: Check[] = [];
  for (const { label, unit } of units(w).filter(u => u.unit.agent)) {
    // A gate that cannot start is red too, yet it would never judge the agent's work.
    const gate = await runGate(cwd, brief, unit).catch((e: unknown) => { if (isBoxDown(e)) return e; throw e; });
    const red = !isBoxDown(gate) && !gate.pass;
    out.push(red ? { id: `trust ${label}`, status: 'PASS', message: `red before the work: ${bounded(failText(gate), 1500)}` } : check(`trust ${label}`, isBoxDown(gate) ? gate.message : unit.fallback ? null : 'the gate passes before the agent works: it verifies nothing'));
  }
  return out;
}

export async function folderCheck(folder: string, cwd: string, opts: FolderOptions): Promise<Check[]> {
  const dir = resolve(folder);
  let spec: FolderSpec;
  try { spec = readSpec(dir); } catch (e) { return [check('workflow.json', (e as Error).message)]; }
  let w: Workflow;
  let shape: Check[];
  // A step that is not a step object (null, a number for a path) is one row, never a stack trace.
  try {
    w = folderWorkflow(dir, opts);
    // A folder may start with an agent: its readiness check is its doctor.
    shape = [...shapeChecks(w).filter(c => c.id !== 'first'), ...filesChecks(dir, spec)];
  } catch (e) { return [check('workflow.json', `${join(dir, 'workflow.json')}: ${(e as Error).message}`)]; }
  return shape.some(c => c.status === 'FAIL') ? shape : [...shape, ...(await trustChecks(w, cwd))];
}
