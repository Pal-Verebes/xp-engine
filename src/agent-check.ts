// `agentCheck`: a ready-made agent step proving the agent, its login and a commit, by a word chosen fresh at every hand-out.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { shQuote } from './os.js';
import { agentDir, scratchDir } from './scratch.js';
import { fileText } from './sandbox.js';
import { check, gateOf, type Step } from './workflow.js';

// The word the agent writes, in its own scratch (taken from the box, never opened there); the word asked, in the host's.
const answerFile = (cwd: string): string => join(agentDir(cwd), 'agent-check');
const wordFile = (cwd: string): string => join(scratchDir(cwd), 'agent-check-word');
const read = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf-8').trim() : '');

// A new word per prompt written: an earlier hand-out's answer never passes.
function context(cwd: string): string {
  const word = randomBytes(4).toString('hex');
  writeFileSync(wordFile(cwd), word);
  const file = answerFile(cwd);
  return `Write the word ${word} into ${file} with one shell command, \`printf '%s' ${word} > ${shQuote([file])}\`; nothing else.`;
}

// No fallback: a red is a broken agent, the world broken.
export const agentCheck = (agent: string): Step => ({
  name: 'agent',
  agent,
  context,
  gate: cwd => {
    const asked = read(wordFile(cwd));
    return gateOf([check('agent', asked && (fileText(answerFile(cwd), cwd) ?? '').trim() === asked ? null : `${answerFile(cwd)} does not hold this hand-out's word`, 'the agent wrote the word')]);
  },
});
