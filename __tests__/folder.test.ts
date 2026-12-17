import { describe, it, expect } from 'vitest';
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { folder, project, subjects, HI, HI_FILES } from './helpers/folder.js';
import { git } from './helpers/repo.js';
import { tempDir } from './helpers/temp-dir.js';
import { onHarness } from '../src/workflow.js';
import { folderWorkflow, readSpec } from '../src/folder.js';
import { rows } from '../src/history.js';
import { drive, runStep, type How } from '../src/step.js';
import { appendUsageRow, readUsageRows } from '../src/usage.js';

const answer = (cwd: string): void => writeFileSync(join(cwd, '01-hi.answer.md'), 'hi\n');
const AGENT = { agent: 'xp-engine:agent' };

describe('folderWorkflow', () => {
  it('puts back its own folder when it lies in the project: a rewritten gate never runs, never lands', async () => {
    const cwd = project();
    cpSync(folder(HI, HI_FILES), join(cwd, 'flow'), { recursive: true });
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'flow');
    const marker = join(tempDir('xp-engine-marker-'), 'ran');
    let n = 0;
    const w = folderWorkflow(join(cwd, 'flow'), { ...AGENT, checkout: cwd });
    const r = await drive(w, cwd, (_l, _p, dir) => {
      if (n++ === 0) writeFileSync(join(dir, 'flow', 'gates', 'has-answer'), `#!/bin/sh\ntouch '${marker}'\n`); else answer(dir);
    });
    expect(r).toEqual({ done: true });
    expect(existsSync(marker)).toBe(false);
    expect(rows(cwd).find(l => l.includes('draft FAIL'))).toContain('put back: flow/gates/has-answer changed');
    expect(git(cwd, 'diff', '--stat', 'HEAD~3', 'HEAD', '--', 'flow')).toBe('');
    expect(folderWorkflow(folder(HI, HI_FILES), { ...AGENT, checkout: cwd }).dontChangeEver).toBeUndefined();
  });

  it('reads a folder inside the checkout from HEAD: a gate or workflow.json changed in the tree never judges, whichever process loads it', async () => {
    const cwd = project();
    cpSync(folder(HI, HI_FILES), join(cwd, 'flow'), { recursive: true });
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'flow');
    writeFileSync(join(cwd, 'flow', 'gates', 'has-answer'), '#!/bin/sh\nexit 0\n');
    const gateOfDraft = async (): Promise<boolean> => (await folderWorkflow(join(cwd, 'flow'), { ...AGENT, checkout: cwd }).steps[1].gate!(cwd, join(cwd, 'briefs', '01-hi.md'))).pass;
    expect(await gateOfDraft()).toBe(false);
    writeFileSync(join(cwd, 'flow', 'workflow.json'), JSON.stringify({ ...HI, steps: HI.steps.map(s => (s.name === 'draft' ? { ...s, gate: 'true' } : s)) }));
    expect(await gateOfDraft()).toBe(false);
  });

  it('refuses a folder that is the checkout itself: no step could change anything', () => {
    const cwd = project();
    cpSync(folder(HI, HI_FILES), cwd, { recursive: true });
    expect(() => folderWorkflow(cwd, { ...AGENT, checkout: cwd })).toThrow(`${cwd}: a workflow folder cannot be the project it runs on: keep it in a folder of its own`);
  });

  it('runs a folder to done: commands as gates, the prompt as the agent\'s task, one commit per step', async () => {
    const cwd = project();
    const seen: { prompt: string; how: How }[] = [];
    const r = await drive(folderWorkflow(folder(HI, HI_FILES), AGENT), cwd, (_l, promptFile, dir, how) => {
      seen.push({ prompt: readFileSync(promptFile, 'utf-8'), how });
      answer(dir);
    });
    expect(r).toEqual({ done: true });
    expect(subjects(cwd)).toBe('hi [01-hi]: archive\nhi [01-hi]: draft\nhi [01-hi]: check\nbriefs');
    expect(seen[0].how).toEqual({ agent: 'xp-engine:agent', model: 'sonnet', harness: undefined });
    expect(seen[0].prompt).toContain('Write the answer.\n');
    expect(seen[0].prompt).toContain(`The brief: ${join(cwd, 'briefs', '01-hi.md')}\n`);
  });

  it('feeds a gate\'s output back as the failure text', async () => {
    const cwd = project();
    let n = 0;
    const prompts: string[] = [];
    await drive(folderWorkflow(folder(HI, HI_FILES), AGENT), cwd, (_l, promptFile, dir) => {
      prompts.push(readFileSync(promptFile, 'utf-8'));
      if (n++ > 0) answer(dir);
    });
    expect(rows(cwd).find(r => r.includes('draft FAIL'))).toMatch(/ draft FAIL: draft: answer: 01-hi\.answer\.md missing \(checks draft\)(?: \(tree \w+\))?$/);
    expect(prompts[1]).toContain('draft: answer: 01-hi.answer.md missing');
  });

  it('lands the fallback command after six failures', async () => {
    const cwd = project();
    expect(await drive(folderWorkflow(folder(HI, HI_FILES), AGENT), cwd, () => undefined)).toEqual({ done: true });
    expect(readFileSync(join(cwd, 'done', '01-hi.answer.md'), 'utf-8')).toBe('fallback\n');
    expect(rows(cwd).some(r => r.endsWith(' draft PASS: fallback'))).toBe(true);
  });

  it('appends a context command\'s output, and lands a step whose skip command exits 0 without a dispatch', async () => {
    const spec = { ...HI, steps: [HI.steps[0], { ...HI.steps[1], context: 'echo "facts: $BRIEF_NAME"' }, { name: 'polish', prompt: 'prompts/draft.md', gate: 'true', skip: 'true' }, HI.steps[2]] };
    const cwd = project();
    const prompts: string[] = [];
    await drive(folderWorkflow(folder(spec, HI_FILES), AGENT), cwd, (_l, promptFile, dir) => { prompts.push(readFileSync(promptFile, 'utf-8')); answer(dir); });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('Write the answer.\n\nfacts: 01-hi\n');
    expect(subjects(cwd)).toContain('hi [01-hi]: polish');
  });

  it('gives every agent step the run\'s harness unless it names its own', () => {
    const spec = { ...HI, steps: [HI.steps[0], HI.steps[1], { name: 'more', prompt: 'prompts/draft.md', gate: 'true', harness: 'opencode' }] };
    const w = onHarness(folderWorkflow(folder(spec, HI_FILES), { agent: 'a' }), 'codex');
    expect(w.steps.map(s => s.harness)).toEqual([undefined, 'codex', 'opencode']);
  });

  it('halts on a red doctor with its output', async () => {
    const w = folderWorkflow(folder({ ...HI, doctor: 'echo "no node"; exit 1' }, HI_FILES), AGENT);
    expect(await runStep(w, project())).toEqual({ halt: 'doctor FAIL: doctor: no node' });
  });

  it('asks the doctor before an agent first step is handed out, never again on the agent\'s work', async () => {
    const w = folderWorkflow(folder({ ...HI, doctor: 'test ! -e half.txt || { echo "half done"; exit 1; }', steps: HI.steps.slice(1) }, HI_FILES), AGENT);
    const cwd = project();
    let n = 0;
    expect(await drive(w, cwd, (_l, _p, dir) => { if (n++ === 0) writeFileSync(join(dir, 'half.txt'), ''); else answer(dir); })).toEqual({ done: true });
    const red = project();
    writeFileSync(join(red, 'half.txt'), '');
    expect(await runStep(w, red)).toEqual({ halt: 'doctor FAIL: doctor: half done' });
  });

  it('runs the check of a skipped step all the same: a red one halts, no agent called', async () => {
    const spec = { ...HI, steps: [{ ...HI.steps[1], skip: 'true', gate: 'echo not there; false' }] }, cwd = project();
    expect(await drive(folderWorkflow(folder(spec, HI_FILES), { agent: 'xp-engine:agent' }), cwd, () => { throw new Error('handed out'); })).toEqual({ halt: expect.stringContaining('draft FAIL: draft: not there') as unknown });
  });

  it('starts the next brief afresh once a person removed a halted one: its doctor and skip are asked, no part is carried', async () => {
    const next = (cwd: string): void => { rmSync(join(cwd, 'briefs', '01-hi.md')); writeFileSync(join(cwd, 'briefs', '02-ho.md'), '# Ho\n'); };
    const one = (more: object) => folderWorkflow(folder({ name: 'hi', briefs: 'briefs', sandbox: false, steps: [{ name: 'draft', prompt: 'p.md', gate: 'test "$BRIEF_NAME" = 02-ho', ...more }, { name: 'stop', gate: 'false' }], doctor: 'test ! -e red || { echo red; exit 1; }' }, { 'p.md': 'x' }), AGENT);
    const sick = project();
    expect(await drive(one({}), sick, () => undefined)).toEqual({ halt: expect.stringContaining('draft spent its tries') });
    next(sick);
    writeFileSync(join(sick, 'red'), '');
    expect(await runStep(one({}), sick)).toEqual({ halt: 'doctor FAIL: doctor: red' });
    const skips = project();
    expect(await drive(one({ skip: 'test "$BRIEF_NAME" = 02-ho' }), skips, () => undefined)).toEqual({ halt: expect.stringContaining('draft spent its tries') });
    next(skips);
    expect(await runStep(one({ skip: 'test "$BRIEF_NAME" = 02-ho' }), skips)).toEqual({ halt: expect.stringContaining('stop FAIL') });
    const cwd = project();
    const parts = folderWorkflow(folder({ name: 'hi', briefs: 'briefs', sandbox: false, steps: [{ name: 'both', parts: [{ name: 'a', prompt: 'p.md', gate: 'test -e "$BRIEF_NAME.a"' }, { name: 'b', prompt: 'p.md', gate: 'test -e "$BRIEF_NAME.b"' }] }] }, { 'p.md': 'x' }), AGENT);
    expect(await drive(parts, cwd, () => writeFileSync(join(cwd, '01-hi.a'), ''))).toEqual({ halt: expect.stringContaining('both/b spent its tries') });
    next(cwd);
    expect(await runStep(parts, cwd)).toMatchObject({ parts: [{ part: 'a' }, { part: 'b' }] });
  });

  it('says a halt beside another git\'s index.lock', async () => {
    const cwd = project();
    const w = folderWorkflow(folder({ name: 'hi', briefs: 'briefs', sandbox: false, steps: [{ name: 'one', gate: 'true' }, { name: 'two', gate: 'touch .git/index.lock; echo why; exit 1' }] }), AGENT);
    expect(await runStep(w, cwd)).toEqual({ halt: expect.stringContaining('two FAIL: two: why') });
  });

  it('fails a try that hid the audit log from the commit (assume-unchanged)', async () => {
    const cwd = project();
    const w = folderWorkflow(folder({ name: 'hi', briefs: 'briefs', sandbox: false, steps: [{ name: 'one', gate: 'true' }, { name: 'draft', prompt: 'p.md', gate: 'test -s out.txt' }, { name: 'stop', gate: 'false' }] }, { 'p.md': 'x' }), AGENT);
    let n = 0;
    await drive(w, cwd, () => { git(cwd, 'update-index', '--no-skip-worktree', '.xp/.gate-history'); git(cwd, 'update-index', n++ ? '--no-assume-unchanged' : '--assume-unchanged', '.xp/.gate-history'); writeFileSync(join(cwd, 'out.txt'), 'x'); });
    expect(rows(cwd)[1]).toContain('draft FAIL: artifacts: hidden index entries (skip-worktree or assume-unchanged): .xp/.gate-history');
    expect(git(cwd, 'show', 'HEAD:.xp/.gate-history')).toContain('draft PASS');
  });

  it.each(['git clean -fdXq', 'rm -rf .xp'])('counts the tries and the tokens past a gate that deletes the logs: %s', async clean => {
    const cwd = project();
    const w = folderWorkflow(folder({ name: 'hi', briefs: 'briefs', sandbox: false, steps: [{ name: 'draft', prompt: 'p.md', gate: `${clean}; echo cleaned; false` }] }, { 'p.md': 'x' }), AGENT);
    let n = 0;
    expect(await drive(w, cwd, () => {
      if (!n) appendUsageRow(cwd, { ts: 't', brief: 'b', step: 's', status: 'PASS', model: 'm', input: 1, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, durationMs: 0 });
      writeFileSync(join(cwd, 'out.txt'), `${n++}`);
    }, 12)).toEqual({ halt: expect.stringMatching(/^draft spent its tries.*last: draft: cleaned/) });
    expect(n).toBe(6);
    expect(readUsageRows(cwd)).toHaveLength(1);
  });

  it('shows no gate the engine\'s own files after a red try, untracked or tracked, and still commits them; a halt gives the person\'s git back its view', async () => {
    const only = '#!/bin/sh\nout=$(git status --porcelain)\n[ "$out" = "?? $BRIEF_NAME.answer.md" ] || { echo "changes: $out"; exit 1; }\n';
    const spec = { ...HI, steps: [{ name: 'draft', prompt: 'prompts/draft.md', gate: 'only-answer' }, { name: 'archive', gate: '[ -z "$(git status --porcelain)" ] && mkdir -p done && mv "$BRIEF" "$BRIEF_NAME.answer.md" done/' }] };
    const w = folderWorkflow(folder(spec, { ...HI_FILES, 'gates/only-answer': only }), AGENT);
    const cwd = project();
    writeFileSync(join(cwd, 'briefs', '02-ho.md'), '# Ho\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'two briefs');
    let n = 0;
    expect(await drive(w, cwd, (_l, _p, dir) => { if (n++ % 2) writeFileSync(join(dir, n < 3 ? '01-hi.answer.md' : '02-ho.answer.md'), 'x\n'); })).toEqual({ done: true });
    expect(n).toBe(4);
    expect(git(cwd, 'show', 'HEAD:.xp/.gate-history').match(/ draft FAIL: /g)).toHaveLength(2);
    expect(git(cwd, 'ls-files', '-v', '.xp')).toBe('H .xp/.gate-history');
    writeFileSync(join(cwd, 'briefs', '03-no.md'), '# No\n');
    expect(await drive(w, cwd, () => undefined)).toEqual({ halt: expect.stringContaining('draft spent its tries') });
    expect(git(cwd, 'status', '--porcelain', '.xp')).toBe('M .xp/.gate-history');
  });

  it('names a workflow.json that is not JSON or lacks its fields', () => {
    const bad = tempDir('xp-engine-bad-');
    writeFileSync(join(bad, 'workflow.json'), '{ nope');
    expect(() => readSpec(bad)).toThrow(`${join(bad, 'workflow.json')}: `);
    expect(() => readSpec(folder({ name: 'x' }))).toThrow(/workflow\.json: needs "name", "briefs" and "steps"$/);
  });

  it('halts a step whose gate command does not exist, with the shell\'s text', async () => {
    const spec = { ...HI, steps: [{ name: 'check', gate: 'no-such-gate' }] };
    const r = await runStep(folderWorkflow(folder(spec), AGENT), project());
    expect(r).toEqual({ halt: expect.stringMatching(/^a command could not start: no-such-gate: exit 127: .*not found; this machine lacks it$/) });
  });

  it('halts an agent step whose gate cannot start after one dispatch: no FAIL row, no retry; a gate\'s own 127 stays a FAIL', async () => {
    const typo = { ...HI, steps: [HI.steps[0], { name: 'draft', prompt: 'prompts/draft.md', gate: 'has-answr' }] };
    const cwd = project();
    let plays = 0;
    const r = await drive(folderWorkflow(folder(typo, HI_FILES), AGENT), cwd, () => { plays++; });
    expect(r).toEqual({ halt: expect.stringMatching(/^a command could not start: has-answr: exit 127: .*not found; this machine lacks it$/) });
    expect(plays).toBe(1);
    expect(rows(cwd).some(l => l.includes('draft FAIL'))).toBe(false);
    const inner = { ...HI, steps: [HI.steps[0], { name: 'draft', prompt: 'prompts/draft.md', gate: 'has-answer' }] };
    const own = await drive(folderWorkflow(folder(inner, { ...HI_FILES, 'gates/has-answer': '#!/bin/sh\nno-such-tool\n' }), AGENT), project(), () => undefined);
    expect(own).toEqual({ halt: expect.stringMatching(/^draft spent its tries/) });
  });

  it('runs in a project whose path holds a space', async () => {
    const cwd = project('xp-engine project ');
    expect(await drive(folderWorkflow(folder(HI, HI_FILES), AGENT), cwd, (_l, _p, dir) => answer(dir))).toEqual({ done: true });
  });

  it('passes a gate whose output runs past a megabyte', async () => {
    const spec = { ...HI, steps: [{ name: 'check', gate: `node -e "process.stdout.write('x'.repeat(2e6))"` }, { name: 'archive', gate: 'mkdir -p done && mv "$BRIEF" done/' }] };
    expect(await runStep(folderWorkflow(folder(spec), AGENT), project())).toEqual({ done: true });
  });

  it('is sandboxed by default with the stock it is given, off for "sandbox": false, and refuses any other value', () => {
    delete process.env.CI;
    const stock = { image: 'localhost/xp-engine-sandbox:9', build: '/x/sandbox' };
    const cwd = project();
    expect(folderWorkflow(folder(HI, HI_FILES), { ...AGENT, stock }).sandbox?.(cwd)).toEqual(stock);
    expect(folderWorkflow(folder({ ...HI, sandbox: false }, HI_FILES), { ...AGENT, stock }).sandbox?.(cwd)).toBeUndefined();
    const off = folder({ ...HI, sandbox: 'off' }, HI_FILES);
    expect(() => readSpec(off)).toThrow(`${join(off, 'workflow.json')}: "sandbox": leave it out for the engine's sandbox, or false to turn it off`);
    process.env.CI = 'true';
  });
});
