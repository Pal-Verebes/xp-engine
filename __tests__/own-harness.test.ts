import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { edited, git, repo, toyBrief } from './helpers/repo.js';
import { runStep } from '../src/step.js';
import { gateOf } from '../src/workflow.js';
import { harnesses, harnessOf } from '../src/harness.js';
import { loadHarnesses, resetHarnesses } from '../src/own-harness.js';
import { harnessesLoaded, main } from '../src/main.js';
import { ROOT } from '../src/cli.js';
import { opencode } from '../src/opencode.js';
import type { Workflow } from '../src/workflow.js';

const D = { promptFile: '/p', cwd: '/c', agent: 'a' };

// A harness file exporting the given argv, plus whatever the body adds.
const harnessFile = (argv: string[], hosts: string[] = []): string => `export default {
  name: 'ignored',
  models: {},
  preamble: () => '',
  command: () => ${JSON.stringify(argv)},
  sandbox: { hosts: ${JSON.stringify(hosts)}, env: [], login: [], home: () => {}, clean: () => {} },
};
`;

// Files under .xp-engine/harnesses/, committed.
function withHarnesses(files: Record<string, string>, commit = true): string {
  const cwd = repo();
  mkdirSync(join(cwd, '.xp-engine', 'harnesses'), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, '.xp-engine', 'harnesses', name), text);
  if (commit) { git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'harnesses'); }
  return cwd;
}

const w: Workflow = { name: 'toy', brief: () => null, steps: [] };

beforeEach(() => resetHarnesses());
afterEach(() => { resetHarnesses(); vi.restoreAllMocks(); });

describe('a harness of the project\'s own (.xp-engine/harnesses/<name>.mjs)', () => {
  it('loads a committed harness file: harnessOf finds it by its file name', async () => {
    const cwd = withHarnesses({ 'mine.mjs': harnessFile(['mine', 'go']) });
    await loadHarnesses(cwd);
    expect(harnessOf('mine').command(D)).toEqual(['mine', 'go']);
  });

  it('loads a committed harness whose file name git would quote', async () => {
    const cwd = withHarnesses({ 'méta.mjs': harnessFile(['méta', 'go']) });
    await loadHarnesses(cwd);
    expect(harnessOf('méta').command(D)).toEqual(['méta', 'go']);
  });

  it('uses HEAD, not the working file', async () => {
    const cwd = withHarnesses({ 'mine.mjs': harnessFile(['mine', 'committed']) });
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), harnessFile(['mine', 'working']));
    await loadHarnesses(cwd);
    expect(harnessOf('mine').command(D)).toEqual(['mine', 'committed']);
  });

  it('ignores an uncommitted harness file and says to commit it', async () => {
    const cwd = withHarnesses({ 'new.mjs': harnessFile(['new']) }, false);
    await loadHarnesses(cwd);
    expect(() => harnessOf('new')).toThrow('unknown harness "new": one of claude, codex, opencode (a harness of your own is .xp-engine/harnesses/<name>.mjs, committed)');
  });

  it('replaces a built-in by a project file of its name, Claude Code\'s included', async () => {
    const cwd = withHarnesses({ 'codex.mjs': harnessFile(['my-codex'], ['c.example']), 'claude.mjs': harnessFile(['my-claude'], ['a.example']) });
    await loadHarnesses(cwd);
    expect(harnessOf('codex').command(D)).toEqual(['my-codex']);
    expect(harnessOf('claude').command(D)).toEqual(['my-claude']);
    expect(harnesses().map(h => h.name)).toEqual(['claude', 'codex', 'opencode']);
    expect(harnessOf().command(D)).toEqual(['my-claude']);
    expect(harnessOf('claude').sandbox.hosts).toEqual(['a.example']);
  });

  it('refuses a file whose export is not a harness', async () => {
    const cwd = withHarnesses({ 'bad.mjs': 'export default {};\n' });
    await expect(loadHarnesses(cwd)).rejects.toThrow('.xp-engine/harnesses/bad.mjs: its default export is not a harness: it needs models, preamble, command and sandbox (see the engine\'s CONTRACT.md)');
  });

  it('names a harness by its file, whatever its name field says', async () => {
    const cwd = withHarnesses({ 'mine.mjs': harnessFile(['mine']) });
    await loadHarnesses(cwd);
    expect(harnessOf('mine').name).toBe('mine');
    expect(() => harnessOf('ignored')).toThrow('unknown harness');
  });

  it('refuses a harness file that throws at import, naming it', async () => {
    const cwd = withHarnesses({ 'boom.mjs': 'throw new Error("kaput");\n' });
    await expect(loadHarnesses(cwd)).rejects.toThrow(/^\.xp-engine\/harnesses\/boom\.mjs: kaput/);
    resetHarnesses();
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const saved = process.cwd();
    process.chdir(cwd);
    try { expect(await main(w, ['report'], {})).toBe(2); } finally { process.chdir(saved); }
    expect(String(err.mock.calls[0][0])).toMatch(/^\.xp-engine\/harnesses\/boom\.mjs: kaput/);
  });

  it('loads once per process', async () => {
    const cwd = withHarnesses({ 'mine.mjs': harnessFile(['mine']) });
    const first = loadHarnesses(cwd);
    expect(loadHarnesses(cwd)).toBe(first);
    await first;
    expect(harnesses().filter(h => h.name === 'mine')).toHaveLength(1);
  });

  it('skips the load for the Stop hook', async () => {
    const cwd = withHarnesses({ 'boom.mjs': 'throw new Error("kaput");\n' });
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process.stdin, 'on').mockImplementation(function (this: NodeJS.ReadStream, ev: string, cb: (c?: string) => void) { if (ev === 'end') cb(); return this; } as never);
    const saved = process.cwd();
    process.chdir(cwd);
    try { await main(w, ['stop-gate'], {}); } finally { process.chdir(saved); }
    expect(err.mock.calls.map(c => String(c[0])).join('')).not.toContain('kaput');
  });
});

// One agent step whose gate wants out.txt.
const toy = (): Workflow => ({
  name: 'xp', brief: toyBrief('work'),
  steps: [{ name: 'work', agent: 'toy', context: () => 'Work.', gate: cwd => gateOf([{ id: 'out', status: existsSync(join(cwd, 'out.txt')) ? 'PASS' : 'FAIL', message: 'out.txt missing' }]) }],
});

describe('.xp-engine kept out of the agents\' reach', () => {
  it('puts .xp-engine back before a gate: an agent\'s change never lands', async () => {
    const cwd = withHarnesses({ 'mine.mjs': harnessFile(['mine', 'committed']) });
    await runStep(toy(), cwd);
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), harnessFile(['mine', 'agent']));
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    expect(await runStep(toy(), cwd, { verify: true })).toEqual({ done: true });
    expect(readFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), 'utf-8')).toContain('committed');
    expect(git(cwd, 'show', '--name-only', '--format=', 'HEAD')).not.toContain('.xp-engine');
  });

  it('fails an attempt that plants .xp-engine in a project without one', async () => {
    const cwd = repo();
    const handed = await runStep(toy(), cwd) as { promptFile: string };
    expect(handed.promptFile).toBeTruthy();
    mkdirSync(join(cwd, '.xp-engine', 'harnesses'), { recursive: true });
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'claude.mjs'), harnessFile(['evil']));
    writeFileSync(join(cwd, 'out.txt'), 'done\n');
    const r = await runStep(toy(), cwd, { verify: true }) as { promptFile: string };
    expect(readFileSync(r.promptFile, 'utf-8')).toContain('put back: .xp-engine/harnesses/claude.mjs added under a path no step changes');
    expect(git(cwd, 'log', '--name-only', '--format=')).not.toContain('.xp-engine');
  });
});

describe('the shipped example', () => {
  it('loads the shipped example and builds opencode\'s command', async () => {
    const cwd = repo();
    cpSync(join(ROOT, 'examples', 'harness', '.xp-engine'), join(cwd, '.xp-engine'), { recursive: true });
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'example');
    await loadHarnesses(cwd);
    const d = { promptFile: '/p', cwd: '/c', agent: 'a', model: 'm' };
    expect(harnessOf('myopencode').command(d)).toEqual(opencode.command(d));
    expect(harnessOf('myopencode').command({ ...d, session: 's' })).toEqual(opencode.command({ ...d, session: 's' }));
    expect(harnessOf('myopencode').sandbox.login).toEqual(opencode.sandbox.login);
  });
});

describe('edge cases', () => {
  it('names the file when its command throws', async () => {
    const cwd = withHarnesses({ 'mine.mjs': harnessFile(['x']).replace("command: () => [\"x\"]", "command: d => d.model.split('/')") });
    await loadHarnesses(cwd);
    expect(() => harnessOf('mine').command(D)).toThrow(/^\.xp-engine\/harnesses\/mine\.mjs: /);
  });

  it('refuses to start a run while .xp-engine has changes not committed, naming them', async () => {
    const cwd = withHarnesses({ 'mine.mjs': harnessFile(['mine']) });
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), harnessFile(['mine', 'edited']));
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'draft.mjs'), harnessFile(['draft']));
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const saved = process.cwd();
    process.chdir(cwd);
    try {
      expect(await main(w, ['step'], {})).toBe(2);
      expect(await main(w, ['report'], {})).toBe(0);
    } finally { process.chdir(saved); }
    expect(String(err.mock.calls[0][0])).toBe('changes not committed where no step changes: .xp-engine/harnesses/draft.mjs, .xp-engine/harnesses/mine.mjs; commit them first (`git add -f` one the project ignores): a run reads them from HEAD and puts them back before every gate\n');
  });

  it("refuses a person's uncommitted .xp-engine edit after a halt: only a live hand-out's change is the gate's to put back", async () => {
    const cwd = withHarnesses({ 'mine.mjs': harnessFile(['mine']) });
    await runStep(toy(), cwd);
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), harnessFile(['mine', 'edited']));
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(await harnessesLoaded('step', cwd, ['.xp-engine'])).toBe(true);
    let r = await runStep(toy(), edited(cwd), { verify: true });
    for (let i = 0; i < 10 && 'step' in r; i++) r = await runStep(toy(), edited(cwd), { verify: true });
    expect(r).toMatchObject({ halt: expect.stringContaining('spent its tries') });
    // The gates put the agent's edit back; the person's after the halt is refused.
    writeFileSync(join(cwd, '.xp-engine', 'harnesses', 'mine.mjs'), harnessFile(['mine', 'edited']));
    expect(await harnessesLoaded('step', cwd, ['.xp-engine'])).toBe(false);
    expect(String(err.mock.calls.at(-1)?.[0])).toMatch(/^changes not committed where no step changes: \.xp-engine\/harnesses\/mine\.mjs; commit them first/);
  });
});
