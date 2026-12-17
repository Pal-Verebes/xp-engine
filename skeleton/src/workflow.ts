// The skeleton workflow: the engine's worked example, every kind of step in four.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { briefName, check, gateOf, type Check, type Workflow } from '@xp/engine';

export const BRIEFS = 'briefs';
export const DONE = 'done';


// Lexicographically first brief, absolute; null when there is none.
export function activeBrief(cwd: string): string | null {
  let files: string[];
  try { files = readdirSync(join(cwd, BRIEFS)).filter(f => f.endsWith('.md')).sort(); } catch { return null; }
  return files.length ? join(cwd, BRIEFS, files[0]) : null;
}

const answerFile = (cwd: string, brief: string): string => join(cwd, `${briefName(brief)}.answer.md`);

// A `## <name>` section's body, trimmed; empty when absent.
const section = (text: string, name: string): string =>
  text.split(/^## /m).slice(1).map(c => c.split('\n')).find(([head]) => head.trim() === name)?.slice(1).join('\n').trim() ?? '';

// Readiness: a title line and a non-empty Ask.
function readiness(brief: string): Check[] {
  const text = readFileSync(brief, 'utf-8');
  return [check('title', /^# \S/.test(text) ? null : 'no title line'), check('ask', section(text, 'Ask') ? null : 'no ## Ask section')];
}

// The answer: present, at least three non-blank lines, no placeholder.
function draftChecks(cwd: string, brief: string): Check[] {
  const file = answerFile(cwd, brief);
  if (!existsSync(file)) return [check('answer', `${basename(file)} missing`)];
  const text = readFileSync(file, 'utf-8');
  return [
    check('answer', text.split('\n').filter(l => l.trim()).length >= 3 ? null : `${basename(file)}: fewer than three lines`),
    check('placeholder', /\bTBD\b|\bTODO\b/.test(text) ? `${basename(file)} holds a placeholder` : null),
  ];
}

const summaryFile = (cwd: string, brief: string): string => join(cwd, `${briefName(brief)}.summary.md`);
const countFile = (cwd: string, brief: string): string => join(cwd, `${briefName(brief)}.count.txt`);

// The summary: present, one non-blank line.
function summaryChecks(cwd: string, brief: string): Check[] {
  const file = summaryFile(cwd, brief);
  if (!existsSync(file)) return [check('summary', `${basename(file)} missing`)];
  return [check('summary', readFileSync(file, 'utf-8').split('\n').filter(l => l.trim()).length === 1 ? null : `${basename(file)}: not one line`)];
}

// The deterministic part does its work in its gate: the answer's word count written beside it.
function countChecks(cwd: string, brief: string): Check[] {
  writeFileSync(countFile(cwd, brief), `${readFileSync(answerFile(cwd, brief), 'utf-8').split(/\s+/).filter(Boolean).length}\n`);
  return [check('count', null)];
}

// The summary's known-good path: the answer's first non-blank line.
const firstLine = (cwd: string, brief: string): void => {
  writeFileSync(summaryFile(cwd, brief), `${readFileSync(answerFile(cwd, brief), 'utf-8').split('\n').find(l => l.trim()) ?? ''}\n`);
};

// The brief and its outputs move to done/<brief>/; a folder that exists refuses.
function archiveChecks(cwd: string, brief: string): Check[] {
  const dir = join(cwd, DONE, briefName(brief));
  if (existsSync(dir)) return [check('done', `${DONE}/${briefName(brief)} exists`)];
  mkdirSync(dir, { recursive: true });
  renameSync(brief, join(dir, basename(brief)));
  renameSync(answerFile(cwd, brief), join(dir, 'answer.md'));
  renameSync(summaryFile(cwd, brief), join(dir, 'summary.md'));
  renameSync(countFile(cwd, brief), join(dir, 'count.txt'));
  return [check('done', null)];
}

// The draft's known-good path: the ask itself, quoted.
const quotedAsk = (cwd: string, brief: string): void => {
  writeFileSync(answerFile(cwd, brief), `# Fallback\n\nThe draft did not land; the ask, quoted:\n\n${readFileSync(brief, 'utf-8')}`);
};

export const skeleton: Workflow = {
  name: 'skel',
  brief: activeBrief,
  steps: [
    { name: 'check', gate: (_cwd, brief) => gateOf(readiness(brief)) },
    {
      name: 'draft', agent: 'skeleton-draft', model: 'haiku',
      context: (cwd, brief) => `Answer the brief in ${answerFile(cwd, brief)} (at least three lines, no TBD or TODO). The brief:\n\n${readFileSync(brief, 'utf-8')}\n`,
      gate: (cwd, brief) => gateOf(draftChecks(cwd, brief)),
      fallback: quotedAsk,
    },
    {
      name: 'extras',
      parts: [
        { name: 'summary', agent: 'skeleton-draft', model: 'haiku', context: (cwd, brief) => `Summarize ${answerFile(cwd, brief)} in one line, written to ${summaryFile(cwd, brief)}.\n`, gate: (cwd, brief) => gateOf(summaryChecks(cwd, brief)), fallback: firstLine },
        { name: 'count', gate: (cwd, brief) => gateOf(countChecks(cwd, brief)) },
      ],
    },
    { name: 'archive', gate: (cwd, brief) => gateOf(archiveChecks(cwd, brief)) },
  ],
};
