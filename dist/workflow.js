// The contract the engine runs: a workflow is steps in order; the engine owns routing, gates, history and commits.
import { basename } from 'node:path';
// The workflow's box is one its agents work outside of.
export const outsideOf = (w, cwd) => !!w.sandbox?.(cwd)?.outside;
export const WORK_DIR = '.xp';
export const briefName = (brief) => basename(brief, '.md');
export const subjectOf = (w, brief, step) => `${w.name} [${briefName(brief)}]: ${step}`;
// Every agent unit that names no harness put on this one (a run's `--harness`); a unit that names its own keeps it.
const unitOn = (name) => (s) => ({
    ...s,
    ...(s.agent ? { harness: s.harness ?? name } : {}),
    ...(s.parts ? { parts: s.parts.map(unitOn(name)) } : {}),
});
export const onHarness = (w, name) => name ? { ...w, steps: w.steps.map(unitOn(name)) } : w;
// Every agent unit the map names put on its address; a deterministic unit and an unnamed one are unchanged.
const placed = (map, label) => (s) => ({
    ...s,
    ...(s.agent ? map[label] ?? {} : {}),
    ...(s.parts ? { parts: s.parts.map(p => placed(map, `${label}/${p.name}`)(p)) } : {}),
});
export const addressed = (w, map) => ({ ...w, steps: w.steps.map(s => placed(map, s.name)(s)) });
export const gateOf = (checks) => ({ pass: checks.every(c => c.status === 'PASS'), checks });
// A row from a problem: FAIL with it, else PASS with the note.
export const check = (id, problem, note = '') => ({ id, status: problem ? 'FAIL' : 'PASS', message: problem ?? note });
