// A box the runtime could not start halts at once, naming the runtime's words; a command that ran in it is judged by its own exit.
import { afterEach, beforeEach, describe, it, expect, onTestFinished, vi } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { edited, repo, toyBrief } from './helpers/repo.js';
import { tempDir } from './helpers/temp-dir.js';
import { BOX_LACKS, BoxDown, containerOf, isBoxDown, projectRun, sandboxChecks, SANDBOX_DOWN, serverPidFile, staleBox, startSandbox, withCopyBox } from '../src/sandbox.js';
import { copiesDir, sandboxDir, throwawayDir } from '../src/scratch.js';
import { git } from './helpers/repo.js';
import { runStep } from '../src/step.js';
import { workspaceDir } from '../src/workspace.js';
import { printDoctor, stopGate } from '../src/main.js';
import { readUsageRows, tokensOf } from '../src/usage.js';
import { dispatchTranscript } from './helpers/transcript.js';
import { gateOf, type Step, type Workflow } from '../src/workflow.js';
import { OUTSIDE_LINE } from '../src/prompt.js';

const PASSWD = 'Error: creating temporary passwd file for container 1f2e: open /home/u/.local/share/containers/storage/overlay/9a/merged/etc/passwd: no such file or directory';
const NETNS = 'Error: failed to mount runtime directory for rootless netns: no such file or directory';

// A fake runtime: `fail-<verb>` fails that verb (first line the exit, the rest stderr; `echo-run` echoes argv); `run --rm` and `exec` run the box's command here; a proxy is at 10.89.0.2; a box lives from `run -d` to `rm` or `stopped()`; else 0.
let state: string;
const path = process.env.PATH;
const home = process.env.HOME;
beforeEach(() => {
  const bin = tempDir('xp-down-bin-');
  state = tempDir('xp-down-state-');
  writeFileSync(join(bin, 'podman'), `#!/bin/sh
echo "$*" >> "${state}/calls"
f="${state}/fail-$1"
if [ -f "$f" ]; then sed 1d "$f" >&2; [ -f "${state}/echo-run" ] && echo "$@" >&2; exit $(head -1 "$f"); fi
case "$1" in
  run) for a; do last="$a"; done; case " $* " in *" --rm "*) exec sh -c "$last" ;; *" -d "*) touch "${state}/up" ;; esac ;;
  rm) rm -f "${state}/up" ;;
  inspect) case "$*" in *IPAddress*) echo 10.89.0.2 ;; *State.Running*) [ -f "${state}/up" ] && echo true ;; *Config.Labels*) cat "${state}/orphan" ;; esac ;;
  ps|network|volume) case "$*" in
    *" inspect "*Labels*) cat "${state}/orphan" ;;
    *label=*.owner=*) if [ -s "${state}/flaky-$1" ]; then sed -i 1d "${state}/flaky-$1"; echo "Error: no such $1" >&2; exit 125; fi
      [ -f "${state}/orphan-$1-$(echo "$*" | sed 's/.*label=\\(.*\\)\\.owner=.*/\\1/')" ] && echo id1 ;;
  esac ;;
  exec) shift; while [ $# -gt 0 ]; do case "$1" in -i) shift ;; -w|-e) shift 2 ;; *) shift; exec "$@" ;; esac; done ;;
esac
exit 0
`);
  chmodSync(join(bin, 'podman'), 0o755);
  process.env.PATH = `${bin}:${path}`;
  process.env.HOME = tempDir('xp-home-');
});
afterEach(() => { process.env.PATH = path; if (home === undefined) delete process.env.HOME; else process.env.HOME = home; });
// A checkout one kind of the runtime's objects (ps, network or volume) names under a label prefix, its one object `id1`.
const orphan = (dir: string, kind = 'ps', prefix = 'xp-engine'): void => { writeFileSync(join(state, 'orphan'), `id1 ${JSON.stringify(dir)}\n`); writeFileSync(join(state, `orphan-${kind}-${prefix}`), ''); };
const fail = (verb: string, code: number, words: string): void => { writeFileSync(join(state, `fail-${verb}`), `${code}\n${words}\n`); };
const down = (code: number, words: string): void => fail('run', code, words);
const up = (): void => { rmSync(join(state, 'fail-run'), { force: true }); };
// The box stopped under the step: its runtime's word, as a reboot leaves it.
const stopped = (): void => { rmSync(join(state, 'up'), { force: true }); };

const history = (cwd: string): string[] => existsSync(join(cwd, '.xp', '.gate-history')) ? readFileSync(join(cwd, '.xp', '.gate-history'), 'utf-8').trim().split('\n') : [];

// An agent step whose gate runs the project's suite in a box of `img` its agent works outside of.
const outside = (): { image: string; outside: boolean } => ({ image: 'img', outside: true });
const suite: Workflow = {
  name: 'xp', brief: toyBrief('work'), sandbox: outside,
  steps: [
    { name: 'ready', gate: () => gateOf([]) },
    { name: 'work', agent: 'toy', context: () => 'Write the suite.', gate: cwd => gateOf([{ id: 'suite', status: projectRun(cwd, 'true').code === 0 ? 'PASS' : 'FAIL', message: 'suite failed' }]) },
  ],
};

describe('an agent working outside its box', () => {
  it('is told its commands run here and the gate\'s in the box, on the same tree; an agent in no box is not', async () => {
    const said = async (w: Workflow): Promise<string> => readFileSync((await runStep(w, repo()) as { promptFile: string }).promptFile, 'utf-8');
    expect(await said(suite)).toContain(OUTSIDE_LINE);
    expect(await said({ ...suite, sandbox: undefined })).not.toContain(OUTSIDE_LINE);
  });
});

describe('a copy box', () => {
  it('throws the runtime\'s words when it could not start', async () => {
    const cwd = repo();
    mkdirSync(sandboxDir(cwd), { recursive: true });
    writeFileSync(join(sandboxDir(cwd), 'plugin'), tempDir('xp-plugin-'));
    down(125, NETNS);
    await expect(withCopyBox(cwd, { image: 'img' }, tempDir('xp-copy-'), async () => 'ran')).rejects.toThrow(/^the box could not start: podman run: .*rootless netns/);
  });
});

describe('a step whose box could not start', () => {
  it('halts at once with one HALT row: no FAIL row, no retry', async () => {
    const cwd = repo();
    expect(await runStep(suite, cwd)).toMatchObject({ step: 'work' });
    stopped();
    down(125, NETNS);
    // Stopped while the agent worked: a halt with no row; the relaunch's start fails with the runtime's words.
    expect(await runStep(suite, cwd, { verify: true })).toEqual({ halt: SANDBOX_DOWN });
    expect(await runStep(suite, cwd, { verify: true })).toEqual({ halt: expect.stringMatching(/^the box could not start: .*rootless netns/) });
    const rows = history(cwd);
    expect(rows.filter(r => r.split(' ')[1] === 'work')).toEqual([]);
    expect(rows.at(-1)).toMatch(/ 01-x HALT: the box could not start: podman run -d: .*rootless netns/);
  });

  it('halts before the doctor with the runtime\'s words, never a missing tool', async () => {
    const cwd = repo();
    down(127, PASSWD);
    const w: Workflow = { ...suite, doctor: c => [{ id: 'needs', status: projectRun(c, 'go version').code === 0 ? 'PASS' : 'FAIL', message: 'go version: missing' }] };
    expect(await runStep(w, cwd)).toEqual({ halt: expect.stringMatching(/^the box could not start: .*passwd/) });
  });

  it('lets the agent end at its Stop hook, no FAIL row; the driver\'s verify then halts', async () => {
    const cwd = repo();
    const r = await runStep(suite, cwd) as { promptFile: string };
    const transcript = dispatchTranscript(r.promptFile);
    stopped();
    down(125, NETNS);
    expect(await stopGate(suite, JSON.stringify({ session_id: 's', agent_type: 'toy', agent_transcript_path: transcript }))).toEqual({ code: 0, stderr: '' });
    expect(history(cwd).filter(row => row.split(' ')[1] === 'work')).toEqual([]);
    expect(await runStep(suite, cwd, { verify: true })).toEqual({ halt: SANDBOX_DOWN });
  });

  it('records the usage of an agent working outside the box from its transcript on the host', async () => {
    const cwd = repo();
    const r = await runStep(suite, cwd) as { promptFile: string };
    const transcript = dispatchTranscript(r.promptFile, [{ type: 'assistant', timestamp: '2026-12-07T02:00:00.000Z', message: { id: 'm', model: 'claude-sonnet-5', usage: { input_tokens: 1000 } } }]);
    expect(await stopGate(suite, JSON.stringify({ session_id: 's', agent_type: 'toy', agent_transcript_path: transcript }))).toEqual({ code: 0, stderr: '' });
    expect(await runStep(suite, cwd, { verify: true })).toEqual({ done: true });
    expect(readUsageRows(cwd).map(u => [u.step, tokensOf(u)])).toEqual([['work', 1000]]);
  });

  it('halts a deterministic part\'s box that could not start with the same words: no FAIL, no way back', async () => {
    const cwd = repo();
    const w: Workflow = {
      name: 'xp', brief: toyBrief('check'), sandbox: outside,
      steps: [
        { name: 'ready', gate: () => gateOf([]) },
        { name: 'check', parts: [
          { name: 'a', agent: 'toy-a', context: () => 'Write a.txt.', gate: c => gateOf([{ id: 'a', status: existsSync(join(c, 'a.txt')) ? 'PASS' : 'FAIL', message: 'a.txt missing' }]) },
          { name: 'm', gate: c => gateOf([{ id: 'm', status: projectRun(c, 'true').code === 0 ? 'PASS' : 'FAIL', message: 'measure failed' }]) },
        ] },
      ],
    };
    expect(await runStep(w, cwd)).toMatchObject({ step: 'check' });
    stopped();
    down(125, NETNS);
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: SANDBOX_DOWN });
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: expect.stringMatching(/^the box could not start: podman run -d: [^\n]*rootless netns[^\n]*$/) });
  });

  it('keeps a part passed before the halt; a relaunch starts the box again, reads a failed part\'s gate first and lands the step with no new hand-out', async () => {
    const cwd = repo();
    const has = (c: string, f: string) => ({ id: f, status: existsSync(join(c, f)) ? 'PASS' as const : 'FAIL' as const, message: `${f} missing` });
    const w: Workflow = {
      name: 'xp', brief: toyBrief('check'), sandbox: outside,
      steps: [
        { name: 'ready', gate: () => gateOf([]) },
        { name: 'check', parts: [
          { name: 'a', agent: 'toy-a', context: () => 'Write a.txt.', gate: c => gateOf([has(c, 'a.txt')]) },
          { name: 'b', agent: 'toy-b', context: () => 'Write b.txt.', gate: c => gateOf([has(c, 'b.txt'), { id: 'suite', status: projectRun(c, 'true').code === 0 ? 'PASS' : 'FAIL', message: 'suite failed' }]) },
        ] },
      ],
    };
    expect(await runStep(w, cwd)).toMatchObject({ step: 'check' });
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    // a passes, b fails on its own: b is handed out again.
    expect(await runStep(w, cwd, { verify: true })).toMatchObject({ step: 'check', parts: [{ part: 'b' }] });
    writeFileSync(join(cwd, 'b.txt'), 'b\n');
    stopped();
    down(125, NETNS);
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: SANDBOX_DOWN });
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: expect.stringMatching(/^the box could not start: /) });
    up();
    expect(await runStep(w, cwd)).toEqual({ done: true });
    expect(git(cwd, 'log', '--format=%s')).toMatch(/^xp \[01-x\]: check$/m);
  });
});

describe('a command that could not start', () => {
  // Builder replay row 1: a tool the machine lacks is the world's, never a try; the step halts at the first gate that meets it.
  it('halts the step at the first try with BOX_LACKS, naming this machine when the sandbox is off', async () => {
    const cwd = repo();
    const w: Workflow = { ...suite, sandbox: undefined, steps: [suite.steps[0], { name: 'work', agent: 'toy', context: () => 'Work.', gate: c => gateOf([{ id: 'tool', status: projectRun(c, 'xp-no-such-tool --version').code === 0 ? 'PASS' : 'FAIL', message: 'tool failed' }]) }] };
    expect(await runStep(w, cwd)).toMatchObject({ step: 'work' });
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: expect.stringMatching(new RegExp(`^${BOX_LACKS}: xp-no-such-tool --version: exit 127: .*not found; this machine lacks it$`)) });
    const rows = history(cwd);
    expect(rows.filter(r => r.split(' ')[1] === 'work')).toEqual([]);
    expect(rows.at(-1)).toMatch(new RegExp(` 01-x HALT: ${BOX_LACKS}: xp-no-such-tool`));
  });

  // `late`'s tool is added to the box between the hook's halt and the relaunch.
  const late = (name: string, file: string): Step => ({ name, agent: 'toy', context: () => 'Work.', gate: c => gateOf([{ id: 'tool', status: existsSync(join(c, file)) && projectRun(c, 'xp-late-tool').code === 0 ? 'PASS' : 'FAIL', message: 'tool failed' }]) });
  const addTool = (): void => { const tool = join(process.env.PATH!.split(':')[0], 'xp-late-tool'); writeFileSync(tool, '#!/bin/sh\n'); chmodSync(tool, 0o755); };
  const hook = (w: Workflow, promptFile: string): ReturnType<typeof stopGate> => stopGate(w, JSON.stringify({ session_id: 's', agent_type: 'toy', agent_transcript_path: dispatchTranscript(promptFile) }));

  it('a plain step the hook halted lands at the relaunch with no new agent once its cause is gone', async () => {
    const cwd = repo();
    const w: Workflow = { ...suite, sandbox: undefined, steps: [suite.steps[0], late('work', 'a.txt')] };
    const r = await runStep(w, cwd) as { promptFile: string };
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    expect(await hook(w, r.promptFile)).toEqual({ code: 0, stderr: '' });
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: expect.stringMatching(new RegExp(`^${BOX_LACKS}: xp-late-tool`)) });
    addTool();
    expect(await runStep(w, cwd)).toEqual({ done: true });
  });

  it('of two parts, one halted by the hook and one passed, hands out neither at the relaunch once the cause is gone', async () => {
    const cwd = repo();
    const a: Step = { name: 'a', agent: 'toy', context: () => 'Work.', gate: c => gateOf([{ id: 'a', status: existsSync(join(c, 'a.txt')) ? 'PASS' : 'FAIL', message: 'a.txt missing' }]) };
    const w: Workflow = { ...suite, sandbox: undefined, brief: toyBrief('check'), steps: [suite.steps[0], { name: 'check', parts: [a, late('b', 'b.txt')] }] };
    const r = await runStep(w, cwd) as { parts: { promptFile: string }[] };
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    writeFileSync(join(cwd, 'b.txt'), 'b\n');
    for (const p of r.parts) expect(await hook(w, p.promptFile)).toEqual({ code: 0, stderr: '' });
    expect(await runStep(w, cwd, { verify: true })).toEqual({ halt: expect.stringMatching(new RegExp(`^${BOX_LACKS}: xp-late-tool`)) });
    addTool();
    expect(await runStep(w, cwd)).toEqual({ done: true });
  });

  it('halts again with no agent while its cause stands, and lands the work once the person committed the cure', async () => {
    const cwd = repo();
    const w: Workflow = { ...suite, sandbox: undefined, steps: [suite.steps[0], late('work', 'a.txt')] };
    await runStep(w, cwd);
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    const halt = { halt: expect.stringMatching(new RegExp(`^${BOX_LACKS}: xp-late-tool`)) };
    expect(await runStep(w, cwd, { verify: true })).toEqual(halt);
    expect(await runStep(w, cwd)).toEqual(halt);
    addTool();
    writeFileSync(join(cwd, 'Containerfile'), 'RUN true\n');
    git(cwd, 'add', 'Containerfile');
    git(cwd, 'commit', '-q', '-m', 'Add the tool');
    expect(await runStep(w, cwd)).toEqual({ done: true });
  });

  it('tells the next agent a red gate of the relaunch, no try spent; that agent killed, the next is handed out with no gate first', async () => {
    const cwd = repo();
    const w: Workflow = { ...suite, sandbox: undefined, steps: [suite.steps[0], late('work', 'a.txt')] };
    await runStep(w, cwd);
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    expect(await runStep(w, cwd, { verify: true })).toHaveProperty('halt');
    addTool();
    rmSync(join(cwd, 'a.txt'));
    const r = await runStep(w, cwd) as { promptFile: string };
    expect(r).toMatchObject({ step: 'work', attempt: 0 });
    expect(readFileSync(r.promptFile, 'utf-8')).toContain('=== PREVIOUS ATTEMPT FAILED THE GATE ===\ntool: tool failed\n');
    expect(history(cwd).filter(row => row.split(' ')[1] === 'work')).toEqual([]);
    writeFileSync(join(cwd, 'a.txt'), 'half\n');
    expect(await runStep(w, cwd)).toMatchObject({ step: 'work', attempt: 0 });
  });

  it('judges nothing first after a halt of another kind: a killed agent\'s work goes to the next agent', async () => {
    const cwd = repo();
    let gates = 0;
    const w: Workflow = { ...suite, steps: [suite.steps[0], { name: 'work', agent: 'toy', context: () => 'Work.', gate: () => { gates++; return gateOf([]); } }] };
    expect(await runStep(w, cwd)).toMatchObject({ step: 'work' });
    stopped();
    down(125, NETNS);
    expect(await runStep(w, cwd)).toEqual({ halt: SANDBOX_DOWN });
    expect(await runStep(w, cwd)).toEqual({ halt: expect.stringMatching(/^the box could not start: /) });
    up();
    expect(await runStep(w, cwd)).toMatchObject({ step: 'work' });
    expect(gates).toBe(0);
  });

  it('lands the finished work after a session opened before the tool was added halted at its doctor', async () => {
    const cwd = repo();
    const w: Workflow = { ...suite, sandbox: undefined, steps: [suite.steps[0], late('work', 'a.txt')] };
    await runStep(w, cwd);
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    expect(await runStep(w, cwd, { verify: true })).toHaveProperty('halt');
    const red = { ...w, doctor: () => [{ id: 'needs', status: 'FAIL' as const, message: 'xp-late-tool: exit 127' }] };
    for (let i = 0; i < 2; i++) expect(await printDoctor(red, cwd, true)).toBe(1);
    expect(history(cwd).at(-1)).toContain(' HALT: doctor FAIL: needs: xp-late-tool');
    addTool();
    expect(await runStep(w, cwd)).toEqual({ done: true });
  });

  it('hands another brief at the same step to an agent of its own, the halted brief removed', async () => {
    const cwd = repo();
    const at = (n: string): string => join(cwd, 'q', `${n}.md`);
    mkdirSync(join(cwd, 'q'));
    for (const n of ['a', 'b']) writeFileSync(at(n), `# ${n}\n`);
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'Add the briefs');
    git(cwd, 'commit', '-q', '--allow-empty', '-m', 'xp [b]: ready');
    const w: Workflow = { name: 'xp', brief: () => ['a', 'b'].map(at).find(existsSync) ?? null, doctor: () => [], steps: [{ name: 'ready', gate: () => gateOf([]) }, late('work', 'a.txt')] };
    expect(await runStep(w, cwd)).toMatchObject({ step: 'work' });
    writeFileSync(join(cwd, 'a.txt'), 'the work of a\n');
    expect(await runStep(w, cwd, { verify: true })).toHaveProperty('halt');
    rmSync(at('a'));
    addTool();
    expect(await runStep(w, cwd)).toMatchObject({ step: 'work' });
  });

  it('hands a killed agent\'s half-done part to a new agent, also when its sibling\'s gate, read first, lacked the tool', async () => {
    const cwd = repo();
    let capped = false;
    const b: Step = { name: 'b', agent: 'toy', context: () => 'Work.', gate: c => gateOf([{ id: 'b', status: existsSync(join(c, 'b.txt')) ? 'PASS' : 'FAIL', message: 'b.txt missing' }]) };
    const w: Workflow = { ...suite, sandbox: undefined, brief: toyBrief('check'), cap: () => capped ? 0 : undefined, steps: [suite.steps[0], { name: 'check', parts: [late('a', 'a.txt'), b] }] };
    const r = await runStep(w, cwd) as { parts: { promptFile: string }[] };
    // One FAIL row of a's hook, then a halt at the cap: the next start reads a's gate first, and hands out both.
    expect((await hook(w, r.parts[0].promptFile)).code).toBe(2);
    capped = true;
    expect(await runStep(w, cwd)).toHaveProperty('halt');
    capped = false;
    expect(await runStep(w, cwd)).toMatchObject({ parts: [{ part: 'a' }, { part: 'b' }] });
    // The session killed, b halfway.
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    writeFileSync(join(cwd, 'b.txt'), 'half\n');
    expect(await runStep(w, cwd)).toEqual({ halt: expect.stringMatching(new RegExp(`^${BOX_LACKS}: xp-late-tool`)) });
    addTool();
    expect(await runStep(w, cwd)).toMatchObject({ step: 'check', parts: [{ part: 'b' }] });
  });

  it('names every red row of the hook\'s halt in the step line, long as they are', async () => {
    const cwd = repo();
    const reds = ['one', 'two', 'three', 'four', 'five'].map(n => `needs: ${n}: ${'x'.repeat(600)}`);
    const w: Workflow = { ...suite, sandbox: undefined, steps: [suite.steps[0], { name: 'work', agent: 'toy', context: () => 'Work.', gate: () => { throw new BoxDown(reds.join('; '), BOX_LACKS, reds); } }] };
    const r = await runStep(w, cwd) as { promptFile: string };
    expect(await hook(w, r.promptFile)).toEqual({ code: 0, stderr: '' });
    const { halt } = await runStep(w, cwd, { verify: true, line: true }) as { halt: string };
    for (const n of ['one', 'two', 'three', 'four', 'five']) expect(halt).toContain(`needs: ${n}: x`);
  });

  // A command's own 127 is judged by its exit; only a first word the machine lacks halts.
  it('keeps a 127 from deeper in a command whose first word is there a FAIL, retried', async () => {
    const cwd = repo();
    const w: Workflow = { ...suite, sandbox: undefined, steps: [suite.steps[0], { name: 'work', agent: 'toy', context: () => 'Work.', gate: c => gateOf([{ id: 'tool', status: projectRun(c, "sh -c 'xp-no-such-tool'").code === 0 ? 'PASS' : 'FAIL', message: 'tool failed' }]) }] };
    expect(await runStep(w, cwd)).toMatchObject({ step: 'work' });
    expect(await runStep(w, edited(cwd), { verify: true })).toMatchObject({ step: 'work', attempt: 1 });
    expect(history(cwd).at(-1)).toMatch(/ work FAIL: tool: tool failed /);
  });

  // Only a bare name is looked up; a path the agent has yet to write, an env assignment or a quoted word keeps its own exit.
  it('keeps the exit of a command whose first word is a path, an assignment or quoted', () => {
    const cwd = repo();
    for (const command of ['./scripts/not-yet.sh', 'bin/not-yet', 'CI=1 sh -c "exit 127"', `"$PWD/not-yet" a`]) expect(projectRun(cwd, command).code).toBe(127);
  });
});

describe('a main box that stopped', () => {
  it('halts a gate\'s project command as the world\'s, never a FAIL charged to the unit', () => {
    const cwd = repo();
    mkdirSync(sandboxDir(cwd), { recursive: true });
    writeFileSync(join(sandboxDir(cwd), 'plugin'), '/plugin');
    let thrown: unknown;
    try { projectRun(cwd, 'true'); } catch (e) { thrown = e; }
    expect(isBoxDown(thrown)).toBe(true);
    expect(String(thrown)).toMatch(/the sandbox is not running/);
  });
});

describe('an export no copy box serves', () => {
  // A copy's command runs only inside `withCopyBox`; any other call is refused with its cure.
  it('refuses, naming withCopyBox', () => {
    const cwd = repo();
    mkdirSync(sandboxDir(cwd), { recursive: true });
    writeFileSync(join(sandboxDir(cwd), 'plugin'), '/plugin');
    writeFileSync(join(state, 'up'), '');
    expect(() => projectRun(cwd, 'true', { dir: join(copiesDir(cwd), 'x') })).toThrow('a copy\'s command runs in its copy box: call it inside withCopyBox');
  });
});

describe('a box its agents work outside of', () => {
  const box = (): boolean => existsSync(join(state, 'up'));

  it('halts a deterministic step on a link out of the project, as a bring-back fails it', async () => {
    const cwd = repo();
    symlinkSync('/etc/passwd', join(cwd, 'outside'));
    expect(await runStep({ ...suite, steps: [suite.steps[0]] }, cwd)).toEqual({ halt: expect.stringMatching(/^ready FAIL: .*outside links outside the project/) });
  });

  it('judges a pinned file the agent changed as put back: the gate reads what would commit', async () => {
    const cwd = repo();
    writeFileSync(join(cwd, 'pinned.txt'), 'committed\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-q', '-m', 'pinned');
    const w: Workflow = { ...suite, dontChangeEver: () => ['pinned.txt'], steps: [suite.steps[0], { name: 'work', agent: 'toy', context: () => 'Work.', gate: c => gateOf([{ id: 'pinned', status: readFileSync(join(workspaceDir(c), 'pinned.txt'), 'utf-8') === 'committed\n' ? 'PASS' : 'FAIL', message: 'the box judged a changed pinned file' }]) }] };
    expect(await runStep(w, cwd)).toMatchObject({ step: 'work' });
    writeFileSync(join(cwd, 'pinned.txt'), 'weakened\n');
    expect(await runStep(w, cwd, { verify: true })).toEqual({ done: true });
    expect(readFileSync(join(cwd, 'pinned.txt'), 'utf-8')).toBe('committed\n');
  });

  it('says in the doctor that only the project\'s commands are boxed', () => {
    expect(sandboxChecks(suite, repo())[0].message).toMatch(/: the project's commands in it; the agents run with your rights$/);
  });
  it('is the engine\'s: kept while the agent works, gone when the brief is through', async () => {
    const cwd = repo();
    expect(await runStep(suite, cwd)).toMatchObject({ step: 'work' });
    expect(box()).toBe(true);
    // The step lands as the engine lands it: its verify passes and commits, and the brief is through.
    expect(await runStep(suite, cwd, { verify: true })).toEqual({ done: true });
    expect(box()).toBe(false);
  });

  it('is removed when the step throws', async () => {
    const cwd = repo();
    const parts: Workflow = { ...suite, steps: [{ name: 'work', parts: [{ name: 'a', agent: 'toy', gate: () => gateOf([]) }, { name: 'b', gate: () => gateOf([]) }] }] };
    await expect(runStep(parts, cwd, { start: () => { throw new Error('crashed'); } })).rejects.toThrow('crashed');
    expect(box()).toBe(false);
  });

  // A box whose checkout is gone is found by its label.
  it('removes, at its start, every box whose checkout is gone', async () => {
    const gone = join(tempDir('xp-gone-'), 'case-x');
    orphan(gone);
    expect(await runStep(suite, repo())).toMatchObject({ step: 'work' });
    expect(readFileSync(join(state, 'calls'), 'utf-8')).toContain('\nrm -f -v -t 0 id1\n');
  });

  // A run killed before its teardown (a test runner under `timeout`) leaves its throwaway checkout; the next throwaway removes it, so the next start's sweep finds it gone.
  it('removes, at its start, the box of a throwaway checkout whose run was killed', async () => {
    const make = `const { throwawayDir } = await import(${JSON.stringify(join(import.meta.dirname, '..', 'src', 'scratch.ts'))}); console.log(throwawayDir('case-k-')); process.kill(process.pid, 'SIGKILL');`;
    const killed = spawnSync(process.execPath, ['--input-type=module', '-e', make], { encoding: 'utf-8' });
    expect(killed.signal).toBe('SIGKILL');
    const left = killed.stdout.trim();
    orphan(left);
    onTestFinished(() => { rmSync(left, { recursive: true, force: true }); });
    rmSync(throwawayDir('case-next-'), { recursive: true });
    expect(await runStep(suite, repo())).toMatchObject({ step: 'work' });
    expect(readFileSync(join(state, 'calls'), 'utf-8')).toContain('\nrm -f -v -t 0 id1\n');
  });

  // A folder of a fixed name in a shared temp dir can be made first by another user, who then owns every checkout in it.
  it('makes throwaway checkouts under a folder of its own, never one made before it', () => {
    const planted = join(tmpdir(), `xp-engine-throwaway-${process.pid}`);
    mkdirSync(planted, { recursive: true });
    const made = throwawayDir('case-p-');
    onTestFinished(() => { rmSync(made, { recursive: true, force: true }); rmSync(planted, { recursive: true, force: true }); });
    expect(made.startsWith(`${planted}/`)).toBe(false);
    expect(throwawayDir('case-q-').startsWith(`${dirname(made)}/`)).toBe(true);
  });

  // A proxy, a network, a home or a stack's service its box left behind carries the labels too.
  it.each([['ps', 'rm -f -v -t 0 id1'], ['network', 'network rm id1'], ['volume', 'volume rm -f id1']])('removes by its own id what a %s listing labels with a gone checkout, never with one that exists', async (kind, removal) => {
    orphan(repo(), kind);
    expect(await runStep(suite, repo())).toMatchObject({ step: 'work' });
    expect(readFileSync(join(state, 'calls'), 'utf-8')).not.toContain(removal);
    orphan(join(tempDir('xp-gone-'), 'case-z'), kind);
    expect(await runStep(suite, repo())).toMatchObject({ step: 'work' });
    expect(readFileSync(join(state, 'calls'), 'utf-8')).toContain(`\n${removal}\n`);
  });

  // Podman answers a listing with an empty list and an error when another process removes a part meanwhile (a `volume ls` beside another worker's stop).
  it.each([['ps', 'rm -f -v -t 0 id1'], ['network', 'network rm id1'], ['volume', 'volume rm -f id1']])('asks again for a %s listing that failed, and says so when it fails each time', async (kind, removal) => {
    const said: string[] = [];
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(t => { said.push(String(t)); return true; });
    onTestFinished(() => { err.mockRestore(); });
    orphan(join(tempDir('xp-gone-'), 'case-f'), kind);
    writeFileSync(join(state, `flaky-${kind}`), 'x\nx\n');
    expect(await runStep(suite, repo())).toMatchObject({ step: 'work' });
    expect(readFileSync(join(state, 'calls'), 'utf-8')).toContain(`\n${removal}\n`);
    expect(said.join('')).not.toContain('not swept');
    writeFileSync(join(state, 'calls'), '');
    writeFileSync(join(state, `flaky-${kind}`), 'x\nx\nx\n');
    expect(await runStep(suite, repo())).toMatchObject({ step: 'work' });
    expect(readFileSync(join(state, 'calls'), 'utf-8')).not.toContain(removal);
    expect(said.join('')).toContain(`podman ${kind}: what gone checkouts left is not swept: Error: no such ${kind}\n`);
  });

  // A live checkout's box swept by another's start: its label's first line alone names a folder that is not there.
  it('keeps what a path with a newline labels while its checkout exists, and what no path can be read from', async () => {
    const live = join(tempDir('xp-line-'), 'a\nb');
    mkdirSync(live);
    orphan(live);
    expect(await runStep(suite, repo())).toMatchObject({ step: 'work' });
    for (const label of ['""', '"/gone', '/gone', '"/gone\ufffd"', '<no value>']) {
      writeFileSync(join(state, 'orphan'), `id1 ${label}\n`);
      expect(await runStep(suite, repo())).toMatchObject({ step: 'work' });
    }
    expect(readFileSync(join(state, 'calls'), 'utf-8')).not.toMatch(/^rm .* id1$/m);
    expect(readFileSync(join(state, 'calls'), 'utf-8')).toMatch(/^inspect --format .*json.* id1$/m);
  });

  // A gone checkout's pid file may name another process by now; a checkout another mount namespace sees (a private /tmp) looks gone from here.
  it('sweeps only the boxes this user started from this mount namespace, and kills no process an orphan\'s pid file names', async () => {
    const gone = join(tempDir('xp-gone-'), 'case-y');
    orphan(gone);
    const other = spawn('sleep', ['30'], { stdio: 'ignore' });
    onTestFinished(() => { other.kill(); });
    writeFileSync(serverPidFile(gone), String(other.pid));
    expect(await runStep(suite, repo())).toMatchObject({ step: 'work' });
    expect(readFileSync(join(state, 'calls'), 'utf-8')).toContain(`ps -aq --filter label=xp-engine.owner=${process.getuid!()}:${readlinkSync('/proc/self/ns/mnt')}`);
    expect(other.exitCode === null && other.signalCode === null).toBe(true);
  });

  it('halts with no row when it stopped while the agent worked, removed; the relaunch starts it again', async () => {
    const cwd = repo();
    expect(await runStep(suite, cwd)).toMatchObject({ step: 'work' });
    stopped();
    writeFileSync(join(state, 'calls'), '');
    expect(await runStep(suite, cwd, { verify: true })).toEqual({ halt: SANDBOX_DOWN });
    expect(readFileSync(join(state, 'calls'), 'utf-8')).not.toMatch(/^run -d --name \S+ --label/m);
    expect(history(cwd).filter(r => / HALT/.test(r))).toEqual([]);
    expect(await runStep(suite, cwd)).toMatchObject({ step: 'work' });
    expect(box()).toBe(true);
  });

  it('starts nothing, and stops nothing, when there is nothing to do', async () => {
    const cwd = repo();
    const none: Workflow = { ...suite, brief: () => null };
    expect(await runStep(none, cwd)).toEqual({ halt: 'nothing to do: no brief' });
    expect(existsSync(join(state, 'calls'))).toBe(false);
  });
});


describe('a box started from inputs that changed since', () => {
  // The proxy runs the runtime was asked for, each up to the next run (its script spans lines, its hosts last).
  const proxies = (): string[] => readFileSync(join(state, 'calls'), 'utf-8').split('run -d --name ').slice(1).filter(c => c.split(' ')[0].endsWith('-proxy'));
  const hosts = (h: string): Workflow => ({ ...suite, sandbox: () => ({ ...outside(), hosts: [h] }) });

  it('the engine\'s own box (outside): stopped and started fresh on the new inputs, no halt, no row', async () => {
    const cwd = repo();
    expect(await runStep(hosts('a.example'), cwd)).toMatchObject({ step: 'work' });
    // Red without the restart: the stale box's halt.
    expect(await runStep(hosts('b.example'), cwd, { verify: true })).not.toHaveProperty('halt');
    expect(proxies().map(l => l.includes('b.example'))).toEqual([false, true]);
    expect(history(cwd).filter(r => r.includes('HALT'))).toEqual([]);
  });

  it('a session\'s box: every step halts naming the changed inputs, no row, never a restart', async () => {
    const cwd = repo();
    const session = (h: string): Workflow => ({ ...suite, sandbox: () => ({ image: 'img', hosts: [h] }) });
    startSandbox(session('a.example'), cwd, tempDir('xp-plugin-'));
    const halt = { halt: 'the box was started before its hosts changed: it still runs the old ones; start a new box: exit the session and open it again (or run again, headless)' };
    expect(await runStep(session('b.example'), cwd)).toEqual(halt);
    expect(await runStep(session('b.example'), cwd)).toEqual(halt);
    // A box started by the engine's own path, now its agents' too: caught as a changed mode.
    expect(await runStep({ ...session('a.example'), sandbox: () => ({ image: 'img', hosts: ['a.example'], outside: true }) }, cwd)).toEqual({ halt: expect.stringContaining('its outside changed') });
    expect(proxies()).toHaveLength(1);
    expect(history(cwd)).toEqual([]);
  });

  it('takes a corrupt or partial record as none, as an older engine\'s box', async () => {
    const cwd = repo();
    const session: Workflow = { ...suite, steps: [suite.steps[0]], sandbox: () => ({ image: 'img' }) };
    startSandbox(session, cwd, tempDir('xp-plugin-'));
    for (const text of ['{"hosts":', 'null', '']) {
      writeFileSync(join(sandboxDir(cwd), 'inputs'), text);
      expect(staleBox(session, cwd)).toBeUndefined();
    }
  });
});
