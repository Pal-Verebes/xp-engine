import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT, ROOT } from '../src/cli.js';
import { claudeCode, COMMAND_BOUND_MS, RELAY_WAIT_MS } from '../src/claude-code.js';

// The Bash call and the Stop hook holding the relay wait, its overrun included, still under the cache.
const SHELL_BOUND_MS = 270_000;

const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf-8');

describe('the plugin', () => {
  it('is named as the CLI dispatches its agent, and listed by its own marketplace', () => {
    const name = (JSON.parse(read('.claude-plugin/plugin.json')) as { name: string }).name;
    expect(AGENT).toBe(`${name}:agent`);
    const market = JSON.parse(readFileSync(join(ROOT, '.claude-plugin', 'marketplace.json'), 'utf-8')) as { plugins: { name: string; source: string }[] };
    expect(market.plugins).toContainEqual(expect.objectContaining({ name, source: './' }));
  });

  it('carries the Apache-2.0 licence', () => {
    expect((JSON.parse(read('package.json')) as { license: string }).license).toBe('Apache-2.0');
    expect((JSON.parse(read('skeleton/package.json')) as { license: string }).license).toBe('Apache-2.0');
    expect(read('LICENSE')).toContain('Version 2.0, January 2004');
    expect(read('NOTICE')).toMatch(/^.+\nCopyright 2026 the .+ authors\n$/);
    expect(readFileSync(join(ROOT, '.gitattributes'), 'utf-8')).toContain('*.cmd text eol=crlf');
  });

  it('gives its agents no Write tool, and runs the stop gate, 270 s, when any subagent stops', () => {
    expect(/^tools: (.*)$/m.exec(read('agents/agent.md'))?.[1]).toBe('Read, Edit, Bash, Grep, Glob');
    expect(read('agents/agent.md')).toContain('Where Read refuses a file as binary, change it in place with Bash, touching only the lines you change.');
    const hooks = JSON.parse(read('hooks/hooks.json')) as { hooks: { SubagentStop: { matcher?: string; hooks: { command: string; timeout: number }[] }[] } };
    expect(hooks.hooks.SubagentStop).toHaveLength(1);
    expect(hooks.hooks.SubagentStop[0].matcher).toBeUndefined();
    expect(hooks.hooks.SubagentStop[0].hooks.map(h => [h.command, h.timeout])).toEqual([
      ['"${CLAUDE_PLUGIN_ROOT}/bin/xp-engine" stop-gate', 270],
    ]);
  });

  it('keeps every wait an agent sits in under Claude\'s 5-minute prompt cache, past the relay\'s own wait', () => {
    const CACHE_MS = 300_000;
    const hookMs = (rel: string): number[] => (JSON.parse(read(rel)) as { hooks: { SubagentStop: { hooks: { timeout: number }[] }[] } }).hooks.SubagentStop[0].hooks.map(h => h.timeout * 1000);
    const bashMs = (text: string): number => Number(/`timeout: (\d+)`/.exec(text)?.[1]);
    const bounds = [...hookMs('hooks/hooks.json'), bashMs(read('agents/relay.md'))];
    expect(bounds).toEqual(bounds.map(() => SHELL_BOUND_MS));
    expect(RELAY_WAIT_MS).toBeLessThan(SHELL_BOUND_MS);
    expect(SHELL_BOUND_MS).toBeLessThan(CACHE_MS);
    // An agent's own command keeps the tool's longest bound: a suite is work, not a wait.
    expect(bashMs(claudeCode.preamble('/p'))).toBe(COMMAND_BOUND_MS);
  });

  it('lets one relay wait out a slow gate: it asks again while the step runs, so a PENDING costs a call, not an agent', () => {
    const relay = read('agents/relay.md');
    expect(relay).toContain('While its whole output is `PENDING`, the step still runs: run the same command again, up to 20 times.');
    expect(relay).not.toContain('no retry');
    expect(relay).toContain('Run nothing else');
  });

  it('leaves what to do on a failed check to the engine\'s retry text', () => {
    for (const a of ['agent', 'writer', 'relay']) expect(read(`agents/${a}.md`)).not.toMatch(/fix exactly|failed a check|check failed/);
  });

  it('brings curl and git in the stock image, for the checks that call them', () => {
    expect(read('sandbox/Containerfile')).toMatch(/apt-get install[^\n]* curl/);
    expect(read('sandbox/Containerfile')).toMatch(/apt-get install[^\n]* git/);
    expect(read('sandbox/Containerfile')).not.toContain('purge');
  });
});

describe('the packages', () => {
  const pkg = (f: string): { engines?: { node?: string }; private?: boolean } => JSON.parse(read(f));
  it('each need Node 22', () => {
    for (const f of ['package.json', 'skeleton/package.json']) expect(pkg(f).engines?.node, f).toBe('>=22');
  });
  it('are private but the engine', () => {
    for (const [f, kept] of [['package.json', undefined], ['skeleton/package.json', true]] as const) expect(pkg(f).private, f).toBe(kept);
  });
});

describe('the version', () => {
  it('is one number, in plugin.json and package.json alike', () => {
    const version = (f: string): string => (JSON.parse(read(f)) as { version: string }).version;
    expect(version('package.json')).toBe(version('.claude-plugin/plugin.json'));
  });
});

describe('the plugin\'s words', () => {
  // Said at session start, where every later command of the plugin would fail.
  it('say that a Node is too old, and nothing on one that is not', () => {
    const hooks = JSON.parse(read('hooks/hooks.json')) as { hooks: Record<string, unknown> };
    expect(hooks.hooks.SessionStart).toEqual([{ matcher: 'startup', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/node-version.mjs"' }] }]);
    const said = (...args: string[]): string => spawnSync('node', [...args, join(ROOT, 'hooks/node-version.mjs')], { encoding: 'utf-8' }).stdout;
    expect(said()).toBe('');
    const old = 'data:text/javascript,Object.defineProperty(process,"version",{value:"v20.1.0"});Object.defineProperty(process,"versions",{value:{...process.versions,node:"20.1.0"}})';
    expect(said('--import', old)).toBe(JSON.stringify({ systemMessage: 'xp-engine needs Node 22 or later; this machine runs v20.1.0' }));
  });

  it('says in the guide how a folder runs in the sandbox, and how to turn it off', () => {
    expect(read('GUIDE.md')).toContain('"sandbox": false');
    expect(read('GUIDE.md')).toContain('xp-engine <folder> session');
  });

  it('is xp-engine 0.22.22', () => {
    expect((JSON.parse(read('package.json')) as { version: string }).version).toBe('0.22.22');
  });

  it('states the harness contract and names the check', () => {
    const contract = read('CONTRACT.md');
    for (const s of ['## A harness of your own', '.xp-engine/harnesses/<name>.mjs', 'XP_HOST', 'host:<port>', 'xp-engine check-harness <name>', 'no relative imports']) expect(contract).toContain(s);
    expect(read('GUIDE.md')).toContain('xp-engine check-harness');
  });
});
