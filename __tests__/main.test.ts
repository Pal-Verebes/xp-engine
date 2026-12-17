import { describe, it, expect, vi, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers/temp-dir.js';
import { scratchDir } from '../src/scratch.js';
import { repo, toyBrief } from './helpers/repo.js';
import { parted } from './helpers/parted.js';
import { main, selfCommand } from '../src/main.js';
import { rows } from '../src/history.js';
import { gateOf, type Workflow } from '../src/workflow.js';

const w: Workflow = { name: 'xp', brief: () => null, steps: [] };

describe('main', () => {
  afterEach(() => vi.restoreAllMocks());

  it('prints usage with the workflow verbs and exits 2 on an unknown command', async () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(await main(w, ['nope'], { probe: () => 0 })).toBe(2);
    expect(err.mock.calls[0][0]).toBe('Usage: step [--verify] [--bg] | part <label> | report [<since>] [--junit] | stop-gate [--no-wait] | probe\n');
  });

  it('a step that throws answers one halt line with its own words, exit 1', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const crash: Workflow = { name: 'xp', brief: () => { throw new Error("git read-tree failed\nerror: Entry '.xp/usage.tsv' not uptodate. Cannot merge."); }, steps: [] };
    const cwd = repo();
    const saved = process.cwd();
    process.chdir(cwd);
    let code: number;
    try { code = await main(crash, ['step'], {}); } finally { process.chdir(saved); }
    const said = out.mock.calls.map(c => String(c[0])).join('').trimEnd().split('\n');
    expect(code).toBe(1);
    expect(said).toHaveLength(1);
    expect(JSON.parse(said[0])).toEqual({ halt: expect.stringContaining("Entry '.xp/usage.tsv' not uptodate. Cannot merge.") });
    expect(err.mock.calls.map(c => String(c[0])).join('')).toContain('at ');
    expect(rows(cwd).filter(r => r.includes('HALT'))).toEqual([]);
  });

  it('prints the report on `report`, JUnit with --junit; two revs are a usage error', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const cwd = repo();
    const saved = process.cwd();
    process.chdir(cwd);
    try {
      expect(await main(w, ['report'], {})).toBe(0);
      expect(await main(w, ['report', 'HEAD', '--junit'], {})).toBe(0);
      expect(await main(w, ['report', 'a', 'b'], {})).toBe(2);
    } finally {
      process.chdir(saved);
    }
    expect(out.mock.calls.map(c => c[0])).toEqual(['**Total:** 0 steps landed, 0 failed attempts, 0m 0s, 0 tokens\n', '<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n\n</testsuites>\n']);
    expect(err.mock.calls[0][0]).toBe('Usage: report [<since>] [--junit]\n');
  });

  it('routes a workflow verb with its arguments and the cwd', async () => {
    const probe = vi.fn(() => 7);
    expect(await main(w, ['probe', 'a', '--record'], { probe })).toBe(7);
    expect(probe).toHaveBeenCalledWith(['a', '--record'], process.cwd());
  });

  it('prints one JSON line for step and exits 1 on a halt', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const saved = process.cwd();
    process.chdir(repo());
    try { expect(await main(w, ['step'], {})).toBe(1); } finally { process.chdir(saved); }
    expect(out.mock.calls[0][0]).toBe('{"halt":"nothing to do: no brief"}\n');
  });

  // A real HALT row: 1,682 characters, npm's error in the cut.
  it('cuts a long halt whose row holds what the line lost', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const message = `${'update-alternatives: warning '.repeat(38)}npm error Class extends value undefined ${'while running runtime '.repeat(25)}`;
    const red: Workflow = { name: 'xp', brief: toyBrief('check'), steps: [{ name: 'check', gate: () => gateOf([{ id: 'image', status: 'FAIL', message }]) }] };
    const cwd = repo();
    const saved = process.cwd();
    process.chdir(cwd);
    try { await main(red, ['step'], {}); } finally { process.chdir(saved); }
    expect(rows(cwd).at(-1)).toContain('npm error Class extends value undefined');
    expect(JSON.parse(String(out.mock.calls[0][0])).halt).toMatch(/… \(cut; \d+ characters\) /);
  });

  it('names every red doctor row in a step line of 1,500 characters, the history holding each longer', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const red = [1, 2, 3, 4, 5].map(n => ({ id: 'needs', status: 'FAIL' as const, message: `tool${n}: exit 1: ${'x'.repeat(970)} no module m${n}` }));
    const w: Workflow = { name: 'xp', brief: toyBrief('check'), doctor: () => red, steps: [{ name: 'check', gate: () => gateOf([]) }] };
    const cwd = repo();
    const saved = process.cwd();
    process.chdir(cwd);
    try { await main(w, ['step'], {}); } finally { process.chdir(saved); }
    const { halt } = JSON.parse(String(out.mock.calls[0][0])) as { halt: string };
    expect(halt.length).toBeLessThanOrEqual(1500);
    const row = rows(cwd).at(-1) as string;
    for (const n of [1, 2, 3, 4, 5]) {
      expect(halt).toMatch(new RegExp(`needs: tool${n}: exit 1: x{100,}… \\(cut; \\d+ characters\\) x+ no module m${n}`));
      expect(row).toMatch(new RegExp(`needs: tool${n}: exit 1: x{400,}… \\(cut; \\d+ characters\\) x+ no module m${n}`));
    }
  });

  it('prints a long halt bounded, its head and tail kept, shorter than its row', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const long = `head ${'x'.repeat(23_000)} tail`;
    const red: Workflow = { name: 'xp', brief: toyBrief('check'), steps: [{ name: 'check', gate: () => gateOf([{ id: 'findings', status: 'FAIL', message: long }]) }] };
    const cwd = repo();
    const saved = process.cwd();
    process.chdir(cwd);
    try { expect(await main(red, ['step'], {})).toBe(1); } finally { process.chdir(saved); }
    const line = String(out.mock.calls[0][0]);
    const { halt } = JSON.parse(line) as { halt: string };
    expect(line.length).toBeLessThanOrEqual(2000);
    expect(halt).toMatch(/^check FAIL: findings: head x+… \(cut; \d+ characters\) x+ tail$/);
    expect(rows(cwd).at(-1)).toMatch(/ HALT: check FAIL: findings: head x{2000,}… \(cut; 23032 characters\) x{1000,} tail$/);
  });

  it('prints a halt of 1,500 characters whole and one of 1,501 cut', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    for (const n of [1500, 1501]) {
      const message = 'x'.repeat(n - 'check FAIL: findings: '.length);
      const red: Workflow = { name: 'xp', brief: toyBrief('check'), steps: [{ name: 'check', gate: () => gateOf([{ id: 'findings', status: 'FAIL', message }]) }] };
      const cwd = repo();
      const saved = process.cwd();
      process.chdir(cwd);
      try { await main(red, ['step'], {}); } finally { process.chdir(saved); }
    }
    const [whole, cut] = out.mock.calls.map(c => (JSON.parse(String(c[0])) as { halt: string }).halt);
    expect(whole).toBe(`check FAIL: findings: ${'x'.repeat(1478)}`);
    expect(cut).toContain('… (cut; 1501 characters) ');
  });

  it('ignores a leftover --agent-id: no warning, the step runs', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const saved = process.cwd();
    process.chdir(repo());
    try { expect(await main(w, ['step', '--verify', '--agent-id', 'a9'], {})).toBe(1); } finally { process.chdir(saved); }
    expect(err).not.toHaveBeenCalled();
    expect(out.mock.calls[0][0]).toBe('{"halt":"nothing to do: no brief"}\n');
  });
  it('step --bg prints the background run\'s output and exits 0', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const cwd = repo();
    const dir = scratchDir(cwd);
    writeFileSync(join(dir, 'bg.pid'), String(spawnSync(process.execPath, ['-e', '']).pid));
    writeFileSync(join(dir, 'bg.out'), '{"done":true}\n');
    const saved = process.cwd();
    process.chdir(cwd);
    try {
      expect(await main(w, ['step', '--verify', '--bg'], {})).toBe(0);
    } finally {
      process.chdir(saved);
    }
    expect(out.mock.calls[0][0]).toBe('{"done":true}\n');
  });

  it('runs the unit a label names on `part <label>`, a part or a plain step, and writes its verdict where verify reads it', async () => {
    const cwd = repo();
    const saved = process.cwd();
    process.chdir(cwd);
    try {
      expect(await main(parted(), ['part', 'check/m'], {})).toBe(0);
      expect(await main(parted(), ['part', 'ready'], {})).toBe(0);
      expect(await main(parted(), ['part', 'check/x'], {})).toBe(0);
    } finally {
      process.chdir(saved);
    }
    expect(readFileSync(join(cwd, 'm.txt'), 'utf-8')).toBe('measured\n');
    const verdict = (label: string) => JSON.parse(readFileSync(join(scratchDir(cwd), `part-${encodeURIComponent(label)}.json`), 'utf-8'));
    expect(verdict('ready')).toEqual({ pass: true, checks: [], tree: expect.stringMatching(/^[0-9a-f]{40}$/) });
    expect(verdict('check/x').checks).toEqual([{ id: 'part', status: 'FAIL', message: 'no unit check/x' }]);
  });

  it('answers usage, exit 2, for `part` without exactly one label', async () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(await main(parted(), ['part', 'check', 'm'], {})).toBe(2);
    expect(await main(parted(), ['part'], {})).toBe(2);
    expect(err.mock.calls[0][0]).toBe('Usage: part <label>\n');
  });

  it('re-runs itself with the arguments before the verb, so a folder survives a part and --bg', () => {
    const saved = process.argv;
    try {
      process.argv = ['/usr/bin/node', '/e/dist/cli.js', 'hello', 'step', '--bg'];
      expect(selfCommand(['step', '--bg'])).toEqual([process.execPath, '/e/dist/cli.js', 'hello']);
      process.argv = ['/usr/bin/node', '/x/xp.js', 'step'];
      expect(selfCommand(['step'])).toEqual([process.execPath, '/x/xp.js']);
    } finally {
      process.argv = saved;
    }
  });
});

describe('the doctor verb', () => {
  afterEach(() => vi.restoreAllMocks());
  const withDoctor: Workflow = { ...w, doctor: () => [{ id: 'a', status: 'PASS', message: 'fine' }, { id: 'b', status: 'FAIL', message: 'nope' }] };

  it('prints the workflow\'s rows and exits 1 on a FAIL; extra arguments exit 2', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(await main(withDoctor, ['doctor'], {})).toBe(1);
    expect(out.mock.calls.map(c => c[0])).toEqual(['PASS a: fine\n', 'FAIL b: nope\n']);
    expect(await main(withDoctor, ['doctor', 'x'], {})).toBe(2);
    expect(err.mock.calls[0][0]).toBe('Usage: doctor\n');
  });

  it('exits 2 with the message when the doctor throws', async () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(await main({ ...w, doctor: () => { throw new Error('boom'); } }, ['doctor'], {})).toBe(2);
    expect(err.mock.calls[0][0]).toBe('boom\n');
  });

  it('is listed in usage only when the workflow declares a doctor', async () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(await main(withDoctor, ['nope'], {})).toBe(2);
    expect(err.mock.calls[0][0]).toBe('Usage: step [--verify] [--bg] | part <label> | report [<since>] [--junit] | stop-gate [--no-wait] | doctor\n');
    expect(await main(w, ['doctor'], {})).toBe(2);
  });
});
