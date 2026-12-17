// A fake writer behind the real hook: each tool call goes through hooks.json's own line, as Claude Code runs it.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ROOT } from '../../src/cli.js';

type Hooks = { hooks: { PreToolUse: { matcher?: string; hooks: { command: string }[] }[] } };

export function hookLine(input: string, env: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } {
  const all = (JSON.parse(readFileSync(join(ROOT, 'hooks/hooks.json'), 'utf-8')) as Hooks).hooks.PreToolUse;
  const line = all.find(h => h.matcher === '*')?.hooks[0].command ?? 'exit 99';
  return spawnSync('/bin/sh', ['-c', line], { input, encoding: 'utf-8', env: { ...process.env, CLAUDE_PLUGIN_ROOT: ROOT, ...env } });
}

// The agent's calls: the hook's words when it refuses, '' when it lets one through; it reads its task first, as its agent file says.
export function fenced(cwd: string, prompt: string, started = true): (tool: string, input: object) => string {
  const agent_id = randomUUID();
  const call = (tool_name: string, tool_input: object): string => {
    const r = hookLine(JSON.stringify({ session_id: 's', agent_id, agent_type: 'xp-engine:writer', cwd, hook_event_name: 'PreToolUse', tool_name, tool_input }));
    return r.status === 0 ? '' : r.stderr || `exit ${r.status}`;
  };
  if (started && call('Read', { file_path: prompt })) throw new Error('the task file is closed');
  return call;
}

// A file written as the agent's Edit would, when the hook lets it: its refusal returned.
export function edit(agent: ReturnType<typeof fenced>, file: string, text: string): string {
  const no = agent('Edit', { file_path: file, old_string: '', new_string: text });
  if (!no) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); }
  return no;
}
