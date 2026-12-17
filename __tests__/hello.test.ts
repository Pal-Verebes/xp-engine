import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { project, subjects } from './helpers/folder.js';
import { AGENT, ROOT } from '../src/cli.js';
import { folderCheck } from '../src/folder-check.js';
import { folderWorkflow } from '../src/folder.js';
import { drive } from '../src/step.js';

const HELLO = join(ROOT, 'folders', 'hello');

// The two agents' work: a three-line answer, then a one-line summary.
const play = (label: string, _p: string, cwd: string): void => {
  if (label === 'draft') writeFileSync(join(cwd, '01-hi.answer.md'), '# Hi\n\nHello there, friend.\nNice to meet you.\n');
  else writeFileSync(join(cwd, '01-hi.summary.md'), 'A greeting.\n');
};

describe('hello', () => {
  it('passes its own check on a fresh project', async () => {
    const checks = await folderCheck(HELLO, project(), { agent: AGENT });
    expect(checks.filter(c => c.status === 'FAIL')).toEqual([]);
  });

  it('runs to done: check, draft, extras (summary and count as one commit), archive', async () => {
    const cwd = project();
    expect(await drive(folderWorkflow(HELLO, { agent: AGENT }), cwd, play)).toEqual({ done: true });
    expect(subjects(cwd)).toBe('hello [01-hi]: archive\nhello [01-hi]: extras\nhello [01-hi]: draft\nhello [01-hi]: check\nbriefs');
    expect(readFileSync(join(cwd, 'done', '01-hi', 'count.txt'), 'utf-8')).toBe('9\n');
  });
});
