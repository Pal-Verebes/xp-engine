import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rows } from '../../src/history.js';
import { toyBrief } from './repo.js';
import { gateOf, type Check, type Workflow } from '../../src/workflow.js';

const has = (cwd: string, file: string): Check[] => [{ id: file, status: existsSync(join(cwd, file)) ? 'PASS' : 'FAIL', message: existsSync(join(cwd, file)) ? '' : `${file} missing` }];
export const labels = (cwd: string): string[] => rows(cwd).map(r => r.split(' ').slice(1).join(' ').replace(/ \(tree \w+\)$/, ''));

// A readiness step, then `check` with two agent parts and a deterministic part that writes its own file.
export const parted = (over: Partial<Record<'a' | 'b', object>> = {}): Workflow => ({
  name: 'xp', brief: toyBrief('check'),
  steps: [
    { name: 'ready', gate: () => gateOf([]) },
    {
      name: 'check', parts: [
        { name: 'a', agent: 'toy-a', model: 'haiku', context: () => 'Write a.txt.', gate: cwd => gateOf(has(cwd, 'a.txt')), ...over.a },
        { name: 'b', agent: 'toy-b', context: () => 'Write b.txt.', gate: cwd => gateOf(has(cwd, 'b.txt')), ...over.b },
        { name: 'm', gate: cwd => { writeFileSync(join(cwd, 'm.txt'), 'measured\n'); return gateOf([]); } },
      ],
    },
  ],
});
