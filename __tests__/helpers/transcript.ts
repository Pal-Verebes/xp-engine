// A step agent's transcript as the harness writes it: the Workflow relay's message first, the driver's dispatch line second.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './temp-dir.js';

export function dispatchTranscript(promptFile: string, extra: object[] = []): string {
  const path = join(tempDir('xp-agent-'), 'agent.jsonl');
  const lines = [
    { type: 'user', message: { role: 'user', content: 'The workflow runs a step.' } },
    { type: 'user', message: { role: 'user', content: [{ type: 'text', text: `Read ${promptFile} with the Read tool and follow it exactly as your task.` }] } },
    ...extra,
  ];
  writeFileSync(path, lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  return path;
}

// A one-call sonnet transcript of `tokens` input tokens.
export function callTranscript(tokens: number): string {
  const path = join(tempDir('xp-agent-'), `agent-${tokens}.jsonl`);
  writeFileSync(path, JSON.stringify({ type: 'assistant', timestamp: '2026-10-06T10:00:00.000Z', message: { id: 'm', model: 'claude-sonnet-5', usage: { input_tokens: tokens } } }) + '\n');
  return path;
}
