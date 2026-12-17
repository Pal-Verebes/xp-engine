// `report [<since>] [--junit]`: what a run did, from the engine's own commits, `.xp/.gate-history` and `.xp/usage.tsv`, as Markdown (a CI job summary) or JUnit XML.
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { handedBrief } from './artifacts.js';
import { git, gitList } from './commit.js';
import { WAY_BACK } from './gate.js';
import { parseRow, rows, type GateRow } from './history.js';
import { walk } from './mark.js';
import { PROJECT_DIR } from './own-harness.js';
import { nextStep } from './router.js';
import { isCopy, recordOf, RUN_DIR } from './scratch.js';
import type { StepResult } from './step.js';
import { readUsageRows, tokensOf } from './usage.js';
import type { Workflow } from './workflow.js';

interface Landed { brief: string; step: string; time: number }
interface Row { second: number; ts: string; step: string; fail?: string; brief?: string; tokens?: number; model?: string }
interface StepReport { brief: string; step: string; landed: boolean; seconds?: number; rows: Row[] }

const SUBJECT = /^\S+ \[([^\]]+)\]: (\S+)$/;
const CUT = 300;
// A failure's detail, cut: a frozen list runs long, and GitHub caps a summary at 1 MiB.
const cut = (d: string): string => (d.length > CUT ? `${d.slice(0, CUT)}…` : d);
const secondOf = (ts: string): number => Math.floor(Date.parse(ts) / 1000);

// The engine's step commits after `since` (every one without it), oldest first.
function landedSince(cwd: string, since?: string): Landed[] {
  const out = git(cwd, ['log', '--reverse', '--format=%ct %s', ...(since ? [`${since}..HEAD`] : [])]);
  return out.split('\n').map(l => ({ time: Number(l.slice(0, l.indexOf(' '))), m: SUBJECT.exec(l.slice(l.indexOf(' ') + 1)) }))
    .filter(c => c.m).map(c => ({ brief: c.m![1], step: c.m![2], time: c.time }));
}

const known = (cwd: string, rev: string): boolean => { try { git(cwd, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]); return true; } catch { return false; } };

// Gate rows and usage rows, oldest first, each with its step (a part's under its step).
function logRows(cwd: string): Row[] {
  const gate = rows(cwd).map(parseRow).filter((p): p is GateRow => p !== null && p.status !== 'HALT')
    .map(p => ({ ts: p.ts, second: secondOf(p.ts), step: p.label.split('/')[0], fail: p.status === 'FAIL' ? `${p.label}: ${cut(p.detail)}` : undefined }));
  const used = readUsageRows(cwd).map(u => ({ ts: u.ts, second: secondOf(u.ts), step: u.step.split('/')[0], brief: u.brief, tokens: tokensOf(u), model: u.model }));
  return [...gate, ...used].sort((a, b) => a.ts.localeCompare(b.ts));
}

// Each row to the first landed step of its name (and brief) at or after it; rows after the last landed step go to the step in flight, older unmatched ones are dropped.
function stepsOf(landed: Landed[], logs: Row[], from: number): StepReport[] {
  const steps: StepReport[] = landed.map((c, i) => ({ brief: c.brief, step: c.step, landed: true, seconds: i ? c.time - landed[i - 1].time : undefined, rows: [] }));
  const last = landed.at(-1);
  const open: Row[] = [];
  for (const r of logs.filter(l => l.second > from)) {
    const i = landed.findIndex(c => c.time >= r.second && c.step === r.step && (!r.brief || r.brief === c.brief));
    if (i >= 0) steps[i].rows.push(r);
    else if (r.second > (last?.time ?? from)) open.push(r);
  }
  if (!open.length) return steps;
  const brief = open.findLast(r => r.brief)?.brief ?? last?.brief ?? '';
  return [...steps, { brief, step: open.at(-1)!.step, landed: false, seconds: open.at(-1)!.second - (last?.time ?? from), rows: open }];
}

// The steps a report shows: those after `since`; without it, or with a rev git does not know, the current brief's.
function reported(cwd: string, since?: string): StepReport[] {
  if (since && known(cwd, since)) return stepsOf(landedSince(cwd, since), logRows(cwd), Number(git(cwd, ['log', '-1', '--format=%ct', since])));
  const all = stepsOf(landedSince(cwd), logRows(cwd), 0);
  const brief = all.at(-1)?.brief;
  let k = all.length;
  while (k > 0 && all[k - 1].brief === brief) k--;
  return all.slice(k).map((s, i) => (i ? s : { ...s, seconds: undefined }));
}

const fails = (s: StepReport): Row[] => s.rows.filter(r => r.fail);
const attempts = (s: StepReport): number => fails(s).length + (s.landed ? 1 : 0);
const tokens = (s: StepReport): number => s.rows.reduce((n, r) => n + (r.tokens ?? 0), 0);
const models = (s: StepReport): string => [...new Set(s.rows.map(r => r.model).filter(Boolean))].join(', ');
const duration = (sec?: number): string => (sec === undefined ? '' : sec >= 3600 ? `${Math.floor(sec / 3600)}h ${Math.floor(sec / 60) % 60}m` : `${Math.floor(sec / 60)}m ${sec % 60}s`);
const count = (n: number): string => (n === 0 ? '' : n < 1000 ? String(n) : n < 1e6 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1e6).toFixed(1)}M`);
const failLine = (r: Row): string => `${r.ts.slice(11, 16)} ${r.fail}`;
const briefs = (steps: StepReport[]): string[] => [...new Set(steps.map(s => s.brief))];

export function report(cwd: string, since?: string): string {
  const steps = reported(cwd, since);
  const out: string[] = [];
  for (const brief of briefs(steps)) {
    const own = steps.filter(s => s.brief === brief);
    out.push(`**${brief}**`, '', '| Step | Result | Attempts | Time | Tokens | Model |', '|---|---|---|---|---|---|');
    for (const s of own) out.push(`| ${s.step} | ${s.landed ? 'landed' : 'not landed'} | ${attempts(s)} | ${duration(s.seconds)} | ${count(tokens(s))} | ${models(s)} |`);
    out.push('');
    const failed = own.flatMap(fails);
    if (failed.length) out.push(...failed.map(r => `- ${failLine(r)}`), '');
  }
  const total = steps.reduce((n, s) => n + (s.seconds ?? 0), 0);
  out.push(`**Total:** ${steps.filter(s => s.landed).length} steps landed, ${steps.flatMap(fails).length} failed attempts, ${duration(total)}, ${count(steps.reduce((n, s) => n + tokens(s), 0)) || '0'} tokens`, '');
  return out.join('\n');
}

// A run's figures, its minutes since `start`.
function took(cwd: string): string {
  const steps = reported(cwd), sum = (of: (s: StepReport) => number): number => steps.reduce((n, s) => n + of(s), 0);
  return `steps done ${sum(s => Number(s.landed))}, tries ${sum(attempts)}, minutes ${Math.ceil((Date.now() - statSync(recordOf(cwd)).mtimeMs) / 60_000)}, tokens ${count(sum(tokens)) || 0}`;
}

// The files a run made or changed, by their paths, ten at most.
function resultOf(cwd: string): string {
  const { start } = JSON.parse(readFileSync(recordOf(cwd), 'utf-8')) as { start: string };
  const files = gitList(cwd, ['diff', '--name-only', '--no-renames', '--diff-filter=d', start, 'HEAD', '--', '.', ...[RUN_DIR, PROJECT_DIR, '.xp'].map(d => `:!${d}`)]);
  return files.length ? ` Result: ${files.slice(0, 10).map(f => join(cwd, f)).join(', ')}${files.length > 10 ? ` and ${files.length - 10} more` : ''}.` : '';
}

// What a drive prints. At the end of a run in a copy the session gets figures and paths alone; an agent's or a check's words stand in the files it names.
export function lastLine(w: Workflow, cwd: string, r: StepResult): string {
  const line = (x: object): string => `${JSON.stringify(x)}\n`, file = join(dirname(cwd), 'halt.txt');
  if (!isCopy(cwd) || 'step' in r) return line(r);
  if ('done' in r) {
    const notes = walk(cwd, RUN_DIR).filter(f => f.startsWith(`${RUN_DIR}/done/`) && basename(f) === 'note.md').map(f => join(cwd, f));
    return line({ done: true, say: `Finished: ${took(cwd)}.${resultOf(cwd)}${notes.length ? ` What its agents noted, open points too: ${notes.join(', ')}` : ''}` });
  }
  const brief = handedBrief(w, cwd), next = brief ? nextStep(w, cwd, brief) : undefined, halt = next && 'step' in next ? next.step.name : 'start';
  writeFileSync(file, `${r.halt.replace(WAY_BACK, '')}\n\nThe files of this run are in ${cwd}: mend them there, then let it go on.\n`);
  return line({ halt, say: `Stopped at "${halt}": ${took(cwd)}. Why, and what to do: ${file}` });
}

// Escaped, and the control characters XML 1.0 forbids (a tool's colour codes) left out.
const xml = (s: string): string => s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function junit(cwd: string, since?: string): string {
  const steps = reported(cwd, since);
  const suites = briefs(steps).map(brief => {
    const own = steps.filter(s => s.brief === brief);
    const cases = own.map(s => {
      const out = fails(s).map(failLine).join('\n');
      return `<testcase name="${xml(s.step)}" time="${s.seconds ?? 0}">${s.landed ? '' : '<failure message="not landed"/>'}${out ? `<system-out>${xml(out)}</system-out>` : ''}</testcase>`;
    });
    return `<testsuite name="${xml(brief)}" tests="${own.length}" failures="${own.filter(s => !s.landed).length}">\n${cases.join('\n')}\n</testsuite>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n${suites.join('\n')}\n</testsuites>\n`;
}
