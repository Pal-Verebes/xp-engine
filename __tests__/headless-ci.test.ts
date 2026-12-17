// `run` as a pipeline does it (CI=true, no session): the built command line, a fake `claude` on PATH that calls the plugin's own hook lines with a headless payload, and what each process sees of the login.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { ROOT } from '../src/cli.js';
import { containerArgs, projectRun } from '../src/sandbox.js';
import { commit, flow, fresh, get, gitHere, ok, put, run, there } from './helpers/copied.js';
import { folder, project, subjects } from './helpers/folder.js';
import { tempDir } from './helpers/temp-dir.js';

// Headless, the agent is the session: `agent_type` from --agent, no `agent_id`. `MODE`: no hook at all, or an agent that tries what is closed to it.
const CLAUDE = `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const { appendFileSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const a = process.argv.slice(2), after = f => a[a.indexOf(f) + 1], log = process.env.FAKE_LOG, plugin = after('--plugin-dir'), session_id = String(process.pid);
appendFileSync(log + '/agent.env', JSON.stringify(process.env) + '\\n');
appendFileSync(log + '/argv', JSON.stringify(a) + '\\n');
const prompt = /Read (.+?) with the Read tool/.exec(after('-p'))[1];
const line = JSON.parse(readFileSync(plugin + '/hooks/hooks.json', 'utf-8')).hooks.PreToolUse.find(h => h.matcher === '*').hooks[0].command;
const tool = (tool_name, tool_input) => {
  if (process.env.MODE === 'no hook') return true;
  const r = spawnSync('/bin/sh', ['-c', line], { input: JSON.stringify({ session_id, cwd: process.cwd(), agent_type: after('--agent'), hook_event_name: 'PreToolUse', tool_name, tool_input }), encoding: 'utf-8', env: { ...process.env, CLAUDE_PLUGIN_ROOT: plugin } });
  appendFileSync(log + '/tools', [r.status, tool_name, tool_input.file_path, r.stderr.trim()].join(' ') + '\\n');
  return r.status === 0;
};
const edit = (file, text) => { if (tool('Edit', { file_path: file, old_string: '', new_string: text })) writeFileSync(file, text); };
tool('Read', { file_path: prompt });
tool('Read', { file_path: process.cwd() + '/secret.txt' });
edit(process.cwd() + '/other.txt', 'x');
mkdirSync('out', { recursive: true });
edit(process.cwd() + '/out/01-hi.txt', 'hi\\n');
const transcript_path = log + '/' + session_id + '.jsonl';
writeFileSync(transcript_path, JSON.stringify({ type: 'user', message: { content: after('-p') } }) + '\\n');
spawnSync('/bin/sh', ['-c', JSON.parse(after('--settings')).hooks.Stop[0].hooks[0].command], { input: JSON.stringify({ session_id, transcript_path }), encoding: 'utf-8', env: process.env });
`;
const SPEC = { name: 'hi', briefs: 'briefs', sandbox: false, doctor: 'sees doctor', steps: [
  { name: 'draft', prompt: 'p.md', agent: 'writer', skip: 'sees skip; false', context: 'sees context', reads: ['briefs/$BRIEF_NAME.md'], writes: ['out/$BRIEF_NAME.txt'], gate: 'sees gate && test -s out/01-hi.txt' },
  { name: 'last', gate: 'sees last && mkdir -p done && mv "$BRIEF" done/' },
] };
const DUMMY = { CLAUDE_CODE_OAUTH_TOKEN: 'dummy-token', ANTHROPIC_API_KEY: 'dummy-key' };

function ciRun(mode = ''): { cwd: string; log: string; code: number | null; out: string } {
  const cwd = project(), log = tempDir('log-'), bin = tempDir('bin-');
  writeFileSync(join(cwd, 'secret.txt'), 'key');
  writeFileSync(join(bin, 'claude'), CLAUDE, { mode: 0o755 });
  const dir = folder(SPEC, { 'p.md': 'Write.', 'gates/sees': '#!/bin/sh\nenv > "$FAKE_LOG/seen.$1.$$"\necho ok\n' });
  const { CLAUDECODE: _, ...env } = process.env;
  spawnSync(process.execPath, [join(ROOT, 'dist/cli.js'), dir, 'mark'], { cwd, env });
  const r = spawnSync(process.execPath, [join(ROOT, 'dist/cli.js'), dir, 'run'], { cwd, encoding: 'utf-8', env: { ...env, ...DUMMY, CI: 'true', MODE: mode, FAKE_LOG: log, PATH: `${bin}${delimiter}${process.env.PATH}` } });
  return { cwd, log, code: r.status, out: `${r.stdout}${r.stderr}` };
}
// The commands that ran, and those that saw a dummy: names only, never an environment.
const ran = (log: string, what?: string): string[] => [...new Set(readdirSync(log).filter(f => f.startsWith('seen.') && (!what || readFileSync(join(log, f), 'utf-8').includes(what))).map(f => f.split('.')[1]))].sort();

describe('xp-engine-ci', () => {
  const CI = join(ROOT, 'bin/xp-engine-ci');

  it('leaves a report without a new file too, as when one of the inbox was edited or deleted', () => {
    const dir = fresh('nothing new');
    gitHere(dir);
    put(dir, 'a.txt', 'x\n');
    commit(dir);
    expect(run(dir, CI, ['job']).status).toBe(0);
    expect(get(dir, 'xp-result/report.md')).toBe('');
  });
  it('runs each file in a copy of its own and leaves the report, one patch of the finished ones, and a stopped one\'s steps; the job is red', () => {
    const dir = fresh('ci');
    gitHere(dir);
    flow(dir, {}, { sandbox: false, steps: [
      { name: 'note', gate: 'echo begun > xp-run/begun.txt' },
      { name: 'one', gate: 'echo "cannot read this one"; ! grep -q bad xp-run/in/* && cat xp-run/in/* >> "answers/$BRIEF_NAME.txt"' },
      { name: 'last', gate: 'mkdir -p xp-run/done && echo "one thing is open" > xp-run/done/note.md && mv "$BRIEF" xp-run/done/' },
    ] });
    for (const [f, text] of [['mails/a.txt', 'good a\n'], ['mails/b c.txt', 'bad\n'], ['mails/d.txt', 'good d\n'], ['answers/old.txt', 'old\n']]) put(dir, f, text);
    commit(dir);
    const env = { ...process.env, CI: 'true' }, files = ['mails/a.txt', 'mails/b c.txt', 'mails/d.txt'];
    expect(run(dir, CI, ['job', ...files], env)).toMatchObject({ status: 2, stderr: expect.stringContaining('was not accepted') as unknown });
    ok(dir, 'git', ['clean', '-fdq']);
    ok(dir, join(ROOT, 'bin/xp-engine'), ['job', 'mark'], env);
    expect(run(dir, CI, ['job', ...files], env).status).toBe(1);
    const report = get(dir, 'xp-result/report.md');
    for (const f of files) expect(report).toContain(`## ${f}\n`);
    expect(report).toContain('cannot read this one');
    expect(report.match(/one thing is open/g)).toHaveLength(2);
    expect(there(dir, 'xp-result/b c.txt.bundle')).toBe(true);
    expect(ok(dir, 'git', ['bundle', 'list-heads', 'xp-result/b c.txt.bundle'])).toContain('HEAD');
    const clone = fresh('ci-clone');
    ok(clone, 'git', ['clone', '-q', dir, '.']);
    ok(clone, 'git', ['apply', join(dir, 'xp-result/result.patch')]);
    expect(ok(clone, 'git', ['status', '--porcelain', '-uall'])).toBe('?? answers/a.txt\n?? answers/d.txt\n');
  }, 60_000);
});

describe('a pipeline run', () => {
  it('holds a headless writer at its paths and lands its work', () => {
    const r = ciRun();
    expect(r.out).toContain('{"done":true}');
    expect(r.code).toBe(0);
    const tools = readFileSync(join(r.log, 'tools'), 'utf-8');
    expect(tools).toMatch(/^2 Read \S+secret\.txt .*closed to you/m);
    expect(tools).toMatch(/^2 Edit \S+other\.txt .*closed to you/m);
    expect(existsSync(join(r.cwd, 'other.txt'))).toBe(false);
    expect(subjects(r.cwd)).toBe('hi [01-hi]: last\nhi [01-hi]: draft\nbriefs');
  });

  it('halts on a writer whose hook never ran, landing nothing of it', () => {
    const r = ciRun('no hook');
    expect(r.out).toContain('draft: its agent worked without the lock on its files');
    expect(r.code).toBe(1);
    expect(subjects(r.cwd)).toBe('briefs');
  });

  it('shows the login to the agents\' process alone: no gate, doctor, context, skip or Stop hook sees it', () => {
    const { log } = ciRun();
    const agent = JSON.parse(readFileSync(join(log, 'agent.env'), 'utf-8').split('\n')[0]) as Record<string, string>;
    expect(Object.keys(DUMMY).filter(k => agent[k] === DUMMY[k as keyof typeof DUMMY])).toEqual(Object.keys(DUMMY));
    expect(ran(log)).toEqual(['context', 'doctor', 'gate', 'last', 'skip']);
    expect(ran(log, 'dummy-')).toEqual([]);
  });

  it('forwards it into no box the agents work outside of', () => {
    const cwd = tempDir('box-');
    Object.assign(process.env, DUMMY);
    mkdirSync(join(cwd, '.git'));
    const named = (outside: boolean): string[] => containerArgs('docker', cwd, { image: 'i', outside }, { plugin: cwd, proxy: 'p' }).filter(a => a in DUMMY).sort();
    try { expect([named(false), named(true)]).toEqual([Object.keys(DUMMY).sort(), []]); } finally { for (const k of Object.keys(DUMMY)) delete process.env[k]; }
  });

  it('shows it to no command of a library gate either', () => {
    const cwd = tempDir('lib-');
    Object.assign(process.env, DUMMY);
    try { expect(projectRun(cwd, 'env | grep -c dummy-').stdout?.trim()).toBe('0'); } finally { for (const k of Object.keys(DUMMY)) delete process.env[k]; }
  });
});
