// The plugin workflow run with a scripted agent(): the relay's replies in, the dispatches and the result out.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dirname, '..', 'workflows', 'drive.js');
interface Call { prompt: string; opts: { agentType: string; model?: string } }
type Script = (agent: (prompt: string, opts: Call['opts']) => Promise<unknown>, log: () => void, phase: () => void, args: unknown) => Promise<unknown>;

async function run(replies: string[] | ((prompt: string) => string), args: unknown): Promise<{ result: unknown; calls: Call[] }> {
  const body = readFileSync(SCRIPT, 'utf-8').replace(/^export const meta = .*$/m, '');
  const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor as new (...a: string[]) => Script;
  const calls: Call[] = [];
  const agent = async (prompt: string, opts: Call['opts']): Promise<unknown> => {
    calls.push({ prompt, opts });
    if (opts.agentType !== 'xp-engine:relay') return 'done';
    return { line: typeof replies === 'function' ? replies(prompt) : replies.shift() ?? '' };
  };
  return { result: await new AsyncFunction('agent', 'log', 'phase', 'args', body)(agent, () => undefined, () => undefined, args), calls };
}

const STEP = '{"step":"draft","agent":"xp-engine:agent","model":"sonnet","attempt":0,"promptFile":"/s/prompt-draft.txt"}';

describe('the run workflow', () => {
  it('relays xp-engine <folder> step, dispatches the plugin agent on the named model, verifies, and returns done', async () => {
    const { result, calls } = await run([STEP, '{"done":true}'], { dir: '/p', folder: 'hello' });
    expect(calls.map(c => [c.prompt, c.opts.agentType, c.opts.model])).toEqual([
      ['( cd "/p" && xp-engine "hello" step --bg ) 2>&1 | tail -1', 'xp-engine:relay', 'haiku'],
      ['Read /s/prompt-draft.txt with the Read tool and follow it exactly as your task.', 'xp-engine:agent', 'sonnet'],
      ['( cd "/p" && xp-engine "hello" step --verify --bg ) 2>&1 | tail -1', 'xp-engine:relay', 'haiku'],
    ]);
    expect(result).toEqual({ done: true });
  });

  it('tells the session, at the end of a run in a copy, to pass on what the engine says and do nothing else', async () => {
    for (const end of [{ done: true, say: 'Done: 1 step.' }, { halt: 'draft', say: 'Stopped.' }]) {
      expect((await run([JSON.stringify(end)], { dir: '/p', folder: 'hello' })).result).toEqual({ ...end, now: 'Tell the person what `say` says. Open no file it names, run nothing.' });
    }
  });

  it('asks for the next step of a run\'s own copy in the same plain words each time, quoted only where a shell would split them', async () => {
    const dir = '/home/x/.cache/xp/runs/shop-a1/shop', odd = '/home/x/.cache/xp/runs/my shop-a1/my shop';
    const { calls } = await run([STEP, '{"done":true}'], { dir, folder: 'job' });
    expect(calls.filter(c => c.opts.agentType === 'xp-engine:relay').map(c => c.prompt)).toEqual([`xp-engine-step ${dir} job`, `xp-engine-step ${dir} job`]);
    expect((await run(['{"done":true}'], { dir: odd, folder: 'job' })).calls[0].prompt).toBe(`xp-engine-step "${odd}" job`);
    expect(readFileSync(join(import.meta.dirname, '..', 'agents', 'relay.md'), 'utf-8')).toContain('`xp-engine-step `');
  });

  it('takes its args as JSON text or as "<dir> <folder>"', async () => {
    expect((await run(['{"done":true}'], '{"dir":"/p","folder":"hello"}')).calls[0].prompt).toBe('( cd "/p" && xp-engine "hello" step --bg ) 2>&1 | tail -1');
    expect((await run(['{"done":true}'], '/p hello')).calls[0].prompt).toBe('( cd "/p" && xp-engine "hello" step --bg ) 2>&1 | tail -1');
  });

  it('plays a dispatch on another harness through the relay, keeps a Claude one as a subagent, and halts when the play did not answer', async () => {
    const codex = '{"step":"draft","agent":"xp-engine:agent","attempt":0,"promptFile":"/s/p.txt","harness":"codex"}';
    const { result, calls } = await run([codex, 'PENDING', '{"played":"draft"}', '{"done":true}'], { dir: '/p', folder: 'hello' });
    expect(calls.map(c => [c.prompt, c.opts.agentType])).toEqual([
      ['( cd "/p" && xp-engine "hello" step --bg ) 2>&1 | tail -1', 'xp-engine:relay'],
      ['( cd "/p" && xp-engine "hello" play "draft" --bg ) 2>&1 | tail -1', 'xp-engine:relay'],
      ['( cd "/p" && xp-engine "hello" play "draft" --bg ) 2>&1 | tail -1', 'xp-engine:relay'],
      ['( cd "/p" && xp-engine "hello" step --verify --bg ) 2>&1 | tail -1', 'xp-engine:relay'],
    ]);
    expect(result).toEqual({ done: true });
    const broken = await run([codex, 'draft: codex exited 1: Not logged in'], { dir: '/p', folder: 'hello' });
    expect(broken.result).toEqual({ halt: 'draft on codex: draft: codex exited 1: Not logged in' });
    const claude = '{"step":"draft","agent":"xp-engine:agent","model":"sonnet","attempt":0,"promptFile":"/s/p.txt","harness":"claude"}';
    expect((await run([claude, '{"done":true}'], { dir: '/p', folder: 'hello' })).calls[1].opts.agentType).toBe('xp-engine:agent');
  });

  it('runs the binary the args name, so a stale xp-engine first on PATH never answers', async () => {
    const codex = '{"step":"draft","agent":"xp-engine:agent","attempt":0,"promptFile":"/s/p.txt","harness":"codex"}';
    const { calls } = await run([codex, '{"played":"draft"}', '{"done":true}'], { dir: '/p', folder: 'hello', bin: '/plugin/bin/xp-engine' });
    expect(calls.map(c => c.prompt)).toEqual([
      '( cd "/p" && "/plugin/bin/xp-engine" "hello" step --bg ) 2>&1 | tail -1',
      '( cd "/p" && "/plugin/bin/xp-engine" "hello" play "draft" --bg ) 2>&1 | tail -1',
      '( cd "/p" && "/plugin/bin/xp-engine" "hello" step --verify --bg ) 2>&1 | tail -1',
    ]);
  });

  it('returns a relay line that is not the engine\'s as a halt, never as a question for the session', async () => {
    expect((await run(['TypeError: boom', 'TypeError: boom'], { dir: '/p', folder: 'hello' })).result).toEqual({ halt: 'no step from the engine, its last line: TypeError: boom' });
  });

  it('asks once more a run, with the plain step, when the relay lost the engine\'s line', async () => {
    const { result, calls } = await run([STEP, 'placeholder', 'PENDING', STEP, 'placeholder', STEP], { dir: '/p', folder: 'hello' });
    const work = 'Read /s/prompt-draft.txt with the Read tool and follow it exactly as your task.';
    const ask = (verb: string): string => `( cd "/p" && xp-engine "hello" ${verb} --bg ) 2>&1 | tail -1`;
    expect(calls.map(c => c.prompt)).toEqual([ask('step'), work, ask('step --verify'), ask('step'), ask('step'), work, ask('step --verify')]);
    expect(result).toEqual({ halt: 'no step from the engine, its last line: placeholder' });
  });

  it('halts with the engine\'s own refusal: the relay runs the line, a mistyped folder says why', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'run-script-'));
    const sh = (prompt: string): string => spawnSync('sh', ['-c', prompt], { encoding: 'utf-8' }).stdout.trim();
    const { result } = await run(sh, { dir, folder: 'helo', bin: join(import.meta.dirname, '..', 'bin', 'xp-engine') });
    expect((result as { halt: string }).halt).toContain('no workflow.json in');
  });
});
