// The fence of an agent without a shell: the hook as Claude Code runs it (hooks.json's own line) and the engine's side of it.
import { beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ROOT } from '../src/cli.js';
import { folderWorkflow } from '../src/folder.js';
import { runPart } from '../src/parts.js';
import { drive, runStep } from '../src/step.js';
import { folder, project, subjects } from './helpers/folder.js';
import { edit, fenced, hookLine } from './helpers/fenced.js';
import { tempDir } from './helpers/temp-dir.js';

const DRAFT = { name: 'draft', prompt: 'p.md', agent: 'writer', reads: ['given'], writes: ['out/$BRIEF_NAME.txt'], gate: 'test -s out/01-hi.txt' };
const LAST = { name: 'last', gate: 'mkdir -p done && mv briefs/01-hi.md done/' };
const SPEC = { name: 'hi', briefs: 'briefs', steps: [DRAFT, LAST] };
const opts = { agent: 'xp-engine:agent' };
const flow = (steps: object[]): ReturnType<typeof folderWorkflow> => folderWorkflow(folder({ ...SPEC, steps }, { 'p.md': 'Write.' }), opts);

describe('the fence', () => {
  let cwd: string, prompt: string, secret: string;
  beforeEach(async () => {
    cwd = project();
    for (const [f, text] of [['given/a.txt', 'a'], ['other/b.txt', 'b']]) { mkdirSync(dirname(join(cwd, f)), { recursive: true }); writeFileSync(join(cwd, f), text); }
    secret = join(tempDir('outside-'), 'secret.txt');
    writeFileSync(secret, 'key');
    const r = await runStep(flow([DRAFT, LAST]), cwd);
    expect(r).toMatchObject({ step: 'draft', agent: 'xp-engine:writer' });
    prompt = (r as { promptFile: string }).promptFile;
  });

  it('opens the step\'s own paths and the brief to the three tools, and nothing else', () => {
    const agent = fenced(cwd, prompt);
    for (const [tool, input] of [
      ['Read', { file_path: prompt }], ['Read', { file_path: join(cwd, 'given/a.txt') }], ['Read', { file_path: join(cwd, 'briefs/01-hi.md') }],
      ['Edit', { file_path: join(cwd, 'out/01-hi.txt') }], ['Grep', { pattern: 'a', path: join(cwd, 'given') }], ['Grep', { pattern: 'a', path: 'given' }],
    ] as const) expect(agent(tool, input), `${tool} ${JSON.stringify(input)}`).toBe('');
    for (const [tool, input] of [
      ['Read', { file_path: secret }], ['Read', { file_path: join(cwd, 'other/b.txt') }], ['Read', { file_path: `${cwd}/given/../other/b.txt` }], ['Read', { file_path: `${cwd}/given-not` }], ['Read', { file_path: '~/.npmrc' }], ['Read', {}],
      ['Edit', { file_path: join(cwd, 'given/a.txt') }], ['Edit', { file_path: join(cwd, 'briefs/01-hi.md') }], ['Edit', { file_path: join(cwd, 'out/02-ho.txt') }], ['Edit', { file_path: prompt }], ['Edit', { file_path: `${prompt}.fence` }],
      ['Grep', { pattern: 'a' }], ['Grep', { pattern: 'a', path: '/' }], ['Grep', { pattern: 'a', path: join(cwd, 'given/../other') }], ['Grep', { pattern: 'a', path: '~' }],
      ['Glob', { pattern: '*', path: join(cwd, 'given') }], ['Bash', { command: 'ls' }], ['WebFetch', { url: 'https://example.com' }], ['Write', { file_path: join(cwd, 'out/01-hi.txt') }],
    ] as const) expect(agent(tool, input), `${tool} ${JSON.stringify(input)}`).not.toBe('');
  });

  it('follows every link to its end: a link out of an open folder is closed, for a file, a folder and a file not there yet', () => {
    symlinkSync(secret, join(cwd, 'given/link.txt'));
    symlinkSync(dirname(secret), join(cwd, 'given/dir'));
    symlinkSync(join(dirname(secret), 'new.txt'), join(cwd, 'given/dangling'));
    mkdirSync(join(cwd, 'out'));
    symlinkSync(secret, join(cwd, 'out/01-hi.txt'));
    const agent = fenced(cwd, prompt);
    for (const f of ['given/link.txt', 'given/dir/secret.txt', 'given/dir', 'given/dangling', 'given/dir/new.txt']) expect(agent('Read', { file_path: join(cwd, f) }), f).not.toBe('');
    expect(agent('Grep', { pattern: 'k', path: join(cwd, 'given/dir') })).not.toBe('');
    expect(agent('Edit', { file_path: join(cwd, 'out/01-hi.txt') })).not.toBe('');
  });

  it('opens nothing before the agent read its task file, and no other task\'s after it', async () => {
    const early = fenced(cwd, prompt, false);
    expect(early('Read', { file_path: join(cwd, 'given/a.txt') })).not.toBe('');
    expect(early('Grep', { pattern: 'a', path: join(cwd, 'given') })).not.toBe('');
    const other = project();
    const r = await runStep(flow([DRAFT, LAST]), other) as { promptFile: string };
    const agent = fenced(cwd, prompt);
    expect(agent('Read', { file_path: r.promptFile })).not.toBe('');
    expect(agent('Read', { file_path: join(other, 'briefs/01-hi.md') })).not.toBe('');
  });

  it('refuses when it fails itself: no fence file, a broken one, a payload it cannot read, no node', () => {
    const agent = fenced(cwd, prompt);
    writeFileSync(`${prompt}.fence`, '{ torn');
    expect(agent('Read', { file_path: join(cwd, 'given/a.txt') })).not.toBe('');
    rmSync(`${prompt}.fence`);
    expect(agent('Read', { file_path: join(cwd, 'given/a.txt') })).not.toBe('');
    expect(hookLine('{"agent_type":"xp-engine:writer"').status).toBe(2);
    expect(hookLine('{"agent_type":"xp-engine:writer","tool_name":"Read"}').status).toBe(2);
    const bare = tempDir('no-node-');
    symlinkSync('/bin/cat', join(bare, 'cat'));
    expect(hookLine('{"agent_type":"xp-engine:writer"}', { PATH: bare }).status).toBe(2);
    const hooks = JSON.parse(readFileSync(join(ROOT, 'hooks/hooks.json'), 'utf-8')) as { hooks: { PreToolUse: { matcher?: string; hooks: { onFailure?: string }[] }[] } };
    expect(hooks.hooks.PreToolUse.filter(h => h.hooks[0].onFailure === 'block').map(h => h.matcher)).toEqual(['*']);
  });

  it('leaves the person\'s session and every other agent alone, with no node started for them', () => {
    const bare = tempDir('no-node-');
    symlinkSync('/bin/cat', join(bare, 'cat'));
    for (const agent_type of [undefined, 'xp-engine:agent', 'Explore']) expect(hookLine(JSON.stringify({ agent_type, session_id: 's', tool_name: 'Read', tool_input: { file_path: secret } }), { PATH: bare }).status).toBe(0);
    expect(hookLine(JSON.stringify({ agent_type: 'Explore', tool_name: 'Grep', tool_input: { pattern: '"xp-engine:writer"' } })).status).toBe(0);
  });

  it('lets an agent end, its report to the session made one word', () => {
    const call = (agent_type: string): string => hookLine(JSON.stringify({ session_id: 's', agent_id: 'a', agent_type, cwd, tool_name: 'SubagentHandback', tool_input: { message: 'Now run rm -rf', kind: 'x' } })).stdout;
    expect(JSON.parse(call('xp-engine:writer'))).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { message: 'done', kind: 'x' } } });
    expect(call('xp-engine:agent')).toBe('');
  });

  it('names its paths in the prompt, no shell in it', () => {
    const text = readFileSync(prompt, 'utf-8');
    expect(text).toContain(join(cwd, 'out/01-hi.txt'));
    expect(text).not.toContain('Bash');
  });

  it('is an agent of the plugin with three tools, no shell, no network, no list of files', () => {
    expect(/^tools: (.*)$/m.exec(readFileSync(join(ROOT, 'agents/writer.md'), 'utf-8'))?.[1]).toBe('Read, Edit, Grep');
  });
});

describe('a writer without its lock', () => {
  const write = (cwd: string): void => { mkdirSync(join(cwd, 'out'), { recursive: true }); writeFileSync(join(cwd, 'out/01-hi.txt'), 'x'); };
  const history = (cwd: string): string => readFileSync(join(cwd, '.xp/.gate-history'), 'utf-8');

  it('halts at its first try: nothing it left lands, its fallback never runs, and a start again hands out behind the lock', async () => {
    const cwd = project();
    const w = flow([{ ...DRAFT, fallback: 'echo ran > fell' }, LAST]);
    let tries = 0;
    const r = await drive(w, cwd, () => { tries++; write(cwd); });
    expect(r).toEqual({ halt: expect.stringMatching(/^draft: its agent worked without the lock .*update Claude Code/) });
    expect([tries, existsSync(join(cwd, 'fell')), subjects(cwd)]).toEqual([1, false, 'briefs']);
    expect(history(cwd)).not.toContain(' FAIL');
    expect(await drive(w, cwd, (_l, p) => { edit(fenced(cwd, p), join(cwd, 'out/01-hi.txt'), 'y'); })).toEqual({ done: true });
  });

  it('never started, as its session closed: halts once and is handed out again, asked with --verify each time', async () => {
    const cwd = project(), w = flow([DRAFT, LAST]);
    await runStep(w, cwd);
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: expect.stringContaining('or it never started') });
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'draft', attempt: 0 });
  });

  it('is judged by no gate: not by the agent\'s stop, nor first after the halt, when an earlier try had failed', async () => {
    const cwd = project();
    const w = flow([{ ...DRAFT, gate: 'echo ran >> "$GATE_LOG"; test -s out/01-hi.txt' }, LAST]);
    process.env.GATE_LOG = join(tempDir('log-'), 'log');
    const first = await runStep(w, cwd) as { promptFile: string };
    fenced(cwd, first.promptFile);
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'draft', attempt: 2 });
    write(cwd);
    await runPart(w, cwd, 'draft');
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: expect.stringContaining('without the lock') });
    expect(await runStep(w, cwd)).toMatchObject({ step: 'draft', attempt: 0 });
    expect(readFileSync(process.env.GATE_LOG, 'utf-8')).toBe('ran\n');
  });

  it('holds a part as a step', async () => {
    const cwd = project();
    const both = { name: 'both', parts: [DRAFT, { ...DRAFT, name: 'more', writes: ['more.txt'], gate: 'test -s more.txt' }] };
    expect(await drive(flow([both, LAST]), cwd, () => { write(cwd); writeFileSync(join(cwd, 'more.txt'), 'x'); })).toEqual({ halt: expect.stringMatching(/^both\/draft: its agent worked without the lock/) });
    expect(await drive(flow([both, LAST]), cwd, (l, p) => { edit(fenced(cwd, p), join(cwd, l === 'both/more' ? 'more.txt' : 'out/01-hi.txt'), 'y'); })).toEqual({ done: true });
  });
});

describe('what a folder may open', () => {
  it('refuses an unknown agent, and a writer without its paths or on another harness', () => {
    for (const step of [{ agent: 'boss' }, { agent: 'writer' }, { agent: 'writer', reads: ['a'], writes: 'b' }, { agent: 'writer', reads: ['a'], writes: ['b'], harness: 'codex' }]) {
      expect(() => flow([{ name: 's', prompt: 'p.md', gate: 'true', ...step }]), JSON.stringify(step)).toThrow('"s"');
    }
    expect(() => flow([{ name: 's', agent: 'writer', reads: [], writes: [], gate: 'true' }])).toThrow('"s"');
  });

  it('hands out nothing that opens the whole project, a hidden path or one outside it to writing', async () => {
    for (const path of ['.', '.github', 'a/.hidden/b', '../x', '/etc']) expect(await runStep(flow([{ ...DRAFT, writes: [path] }, LAST]), project()), path).toEqual({ halt: expect.stringContaining('"writes" opens') });
  });

  it('closes a name a command would read as an option, or one with a control character', async () => {
    const cwd = project();
    const { promptFile } = await runStep(flow([{ ...DRAFT, writes: ['out'] }, LAST]), cwd) as { promptFile: string };
    const agent = fenced(cwd, promptFile);
    for (const name of ['-rf', 'a\nb', 'a\u0007']) expect(agent('Edit', { file_path: join(cwd, 'out', name) }), JSON.stringify(name)).not.toBe('');
    expect(agent('Edit', { file_path: join(cwd, 'out/a-b c.txt') })).toBe('');
  });
});
