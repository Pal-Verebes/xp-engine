// The hook's answer for a writer inside its run's own copy, and everyone and everything it must not answer for.
import { beforeEach, expect, it } from 'vitest';
import { cpSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { folderWorkflow } from '../src/folder.js';
import { runStep } from '../src/step.js';
import { folder, project } from './helpers/folder.js';
import { fenced, hookLine } from './helpers/fenced.js';
import { tempDir } from './helpers/temp-dir.js';

const spec = (writes: string[]): object => ({ name: 'hi', briefs: 'briefs', steps: [
  { name: 'draft', prompt: 'p.md', agent: 'writer', reads: ['given', '/etc/hostname'], writes, gate: 'test -s out/01-hi.txt' },
  { name: 'last', gate: 'mkdir -p done && mv briefs/01-hi.md done/' },
] });
let copy: string, prompt: string, n = 0;
// asked = the hook says nothing and the person's mode decides; allowed = the hook answers; refused = exit 2.
function verdict(tool_name: string, tool_input: object, who: object = {}): string {
  const r = hookLine(JSON.stringify({ session_id: 's', agent_id: 'w', agent_type: 'xp-engine:writer', cwd: '/', permission_mode: 'default', hook_event_name: 'PreToolUse', tool_name, tool_input, ...who }));
  if (r.status !== 0) return 'refused';
  return r.stdout ? (JSON.parse(r.stdout) as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision.replace('allow', 'allowed') : 'asked';
}
const lay = async (cwd: string, writes = ['out/$BRIEF_NAME.txt']): Promise<string> => {
  mkdirSync(join(cwd, 'given'), { recursive: true });
  writeFileSync(join(cwd, 'given/a.txt'), 'a');
  return (await runStep(folderWorkflow(folder(spec(writes), { 'p.md': 'Write.' }), { agent: 'xp-engine:agent' }), cwd) as { promptFile: string }).promptFile;
};
beforeEach(async () => {
  process.env.XDG_CACHE_HOME = realpathSync(tempDir('cache-'));
  const run = join(process.env.XDG_CACHE_HOME, 'xp/runs', `run${n++}`);
  copy = join(run, 'project');
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, 'run.json'), '{}');
  cpSync(project(), copy, { recursive: true });
  mkdirSync(join(copy, 'xp-run'));
  renameSync(join(copy, 'briefs'), join(copy, 'xp-run/briefs'));
  prompt = await lay(copy);
});
const read = (f: string): object => ({ file_path: f });

it('answers for the writer on its task file and on its paths in the copy, for the three tools', () => {
  expect(verdict('Read', read(prompt))).toBe('allowed');
  expect(verdict('Read', read(join(copy, 'given/a.txt')))).toBe('allowed');
  expect(verdict('Edit', read(join(copy, 'out/01-hi.txt')))).toBe('allowed');
  expect(verdict('Grep', { pattern: 'a', path: join(copy, 'given') })).toBe('allowed');
});

it('answers nobody else: the session, other agents, another plugin\'s writer, a session started as the writer, plan mode', () => {
  for (const who of [{ agent_type: undefined, agent_id: undefined }, { agent_type: 'Explore' }, { agent_type: 'xp-engine:agent' }, { agent_type: 'xp-engine:relay' }, { agent_type: 'other:writer' }, { agent_type: 'writer' }, { agent_type: 'xp-engine:writer2' }, { agent_type: 'x-xp-engine:writer' }])
    for (const f of [prompt, join(copy, 'given/a.txt')]) expect(verdict('Read', read(f), who), JSON.stringify(who)).toBe('asked');
  expect(verdict('Read', read(prompt), { agent_id: undefined })).toBe('asked');
  expect(verdict('Read', read(prompt), { agent_id: 'p', permission_mode: 'plan' })).toBe('asked');
});

it('answers for no shell and no path outside, by its words, by dots or by a link', () => {
  verdict('Read', read(prompt));
  symlinkSync('/etc/passwd', join(copy, 'given/link'));
  symlinkSync('/etc', join(copy, 'given/dir'));
  symlinkSync('/etc', join(copy, 'out'));
  for (const [tool, input] of [['Bash', { command: 'ls' }], ['Write', read(join(copy, 'out/01-hi.txt'))], ['Read', read('/etc/passwd')], ['Read', read(join(copy, 'given/link'))], ['Read', read(join(copy, 'given/dir/passwd'))], ['Read', read(`${copy}/given/../.git/config`)], ['Edit', read(join(copy, 'out/01-hi.txt'))], ['Edit', read(prompt)], ['Grep', { pattern: 'a' }]] as const)
    expect(verdict(tool, input), `${tool} ${JSON.stringify(input)}`).toBe('refused');
  // A path the folder opened outside the copy stays the person's to allow.
  expect(verdict('Read', read('/etc/hostname'))).toBe('asked');
});

it('answers nothing after the copy was swapped for a link, before or after the hand-out', async () => {
  verdict('Read', read(prompt));
  const away = join(realpathSync(tempDir('away-')), 'x');
  renameSync(copy, away);
  symlinkSync(away, copy);
  expect(verdict('Read', read(join(copy, 'given/a.txt')))).not.toBe('allowed');
  expect(verdict('Edit', read(join(copy, 'out/01-hi.txt')))).not.toBe('allowed');
  expect(verdict('Read', read(prompt), { agent_id: 'new' })).not.toBe('allowed');
  const again = await lay(copy);
  expect(verdict('Read', read(again), { agent_id: 'later' })).not.toBe('allowed');
  expect(verdict('Read', read(join(copy, 'given/a.txt')), { agent_id: 'later' })).not.toBe('allowed');
});

it('answers nothing in a checkout that is no copy, without its record, or by a task file and fence someone planted', async () => {
  const cwd = project(), mine = await lay(cwd);
  expect(verdict('Read', read(mine), { agent_id: 'own' })).toBe('asked');
  expect(verdict('Read', read(join(realpathSync(cwd), 'given/a.txt')), { agent_id: 'own' })).toBe('asked');
  const planted = join(copy, 'given/task.txt');
  writeFileSync(planted, 'x');
  writeFileSync(`${planted}.fence`, JSON.stringify({ reads: [copy], writes: [copy], keep: [] }));
  writeFileSync(join(dirname(planted), 'cwd'), copy);
  expect(verdict('Read', read(planted), { agent_id: 'fooled' })).toBe('asked');
  expect(verdict('Edit', read(join(copy, 'out/01-hi.txt')), { agent_id: 'fooled' })).toBe('asked');
  rmSync(join(dirname(copy), 'run.json'));
  expect(verdict('Read', read(prompt))).toBe('asked');
});

it('opens the whole copy to a step that says so, but never the brief, a hidden file or git', async () => {
  const agent = fenced(copy, await lay(copy, ['.']));
  for (const f of ['new.txt', 'given/a.txt', 'out/deep/x']) expect(agent('Edit', read(join(copy, f))), f).toBe('');
  expect(agent('Read', read(join(copy, 'xp-run/briefs/01-hi.md')))).toBe('');
  for (const f of ['xp-run/briefs/01-hi.md', '.git/config', '.gitignore', '.xp-engine/x']) expect(agent('Edit', read(join(copy, f))), f).not.toBe('');
});
