import { afterEach, describe, it, expect, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers/temp-dir.js';
import { appendUsageRow, readUsageRows, tokensOf } from '../src/usage.js';
import { transcriptUsage, usageAt } from '../src/claude-code.js';

// One transcript line per entry; an API call can span several lines sharing one message id, whose usage fields only grow.
function call(id: string, model: string, timestamp: string, usage: Record<string, unknown>) {
  return { type: 'assistant', timestamp, message: { id, model, usage } };
}

function writeTranscript(path: string, entries: unknown[]): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, entries.map(e => JSON.stringify(e)).join('\n') + '\n');
}

const SONNET_CALL = [
  { type: 'user', timestamp: '2026-09-16T10:00:00.000Z', message: { content: 'go' } },
  call('m1', 'claude-sonnet-5', '2026-09-16T10:00:05.000Z', {
    input_tokens: 10, cache_creation_input_tokens: 1_000_000,
    cache_creation: { ephemeral_5m_input_tokens: 1_000_000, ephemeral_1h_input_tokens: 0 },
    cache_read_input_tokens: 0, output_tokens: 100,
  }),
  call('m1', 'claude-sonnet-5', '2026-09-16T10:00:06.000Z', {
    input_tokens: 10, cache_creation_input_tokens: 1_000_000,
    cache_creation: { ephemeral_5m_input_tokens: 1_000_000, ephemeral_1h_input_tokens: 0 },
    cache_read_input_tokens: 0, output_tokens: 1000,
  }),
];
const HAIKU_CALL = call('m2', 'claude-haiku-4-5-20251001', '2026-09-16T10:01:00.000Z', {
  input_tokens: 0, cache_creation_input_tokens: 1_000_000,
  cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1_000_000 },
  cache_read_input_tokens: 2_000_000, output_tokens: 0,
});

describe('transcriptUsage: tokens by kind and the exact model id read from a transcript', () => {
  it('skips an assistant line without a model or an id', () => {
    const path = join(tempDir('xp-transcript-'), 't.jsonl');
    writeTranscript(path, [...SONNET_CALL, { type: 'assistant', timestamp: '2026-09-16T10:00:07.000Z', message: { usage: { input_tokens: 5 } } }]);
    const u = transcriptUsage(readFileSync(path, 'utf-8'))!;
    expect(u.model).toBe('claude-sonnet-5');
    expect(tokensOf(u)).toBe(1_001_010);
  });

  it('counts every API call once by kind, names every model seen, and skips a torn line', () => {
    const path = join(tempDir('xp-transcript-'), 't.jsonl');
    writeTranscript(path, [...SONNET_CALL, HAIKU_CALL]);
    writeFileSync(path, readFileSync(path, 'utf-8') + '{"type":"assistant","timestamp":"2026-09-16T10:01:01.000Z","mess');
    const u = transcriptUsage(readFileSync(path, 'utf-8'))!;
    // m1: 10 in + 1M 5-minute cache write + 1000 out; m2: 1M 1-hour cache write + 2M cache read
    // Two models in one transcript: the row names both, in order of appearance, never one for the other's tokens.
    expect(u).toEqual({ model: 'claude-sonnet-5+claude-haiku-4-5-20251001', input: 10, cacheWrite5m: 1_000_000, cacheWrite1h: 1_000_000, cacheRead: 2_000_000, output: 1000, durationMs: 60_000 });
    expect(tokensOf(u)).toBe(4_001_010);
  });

  it('counts a model it has never seen like any other: tokens are tokens, the id is kept', () => {
    const path = join(tempDir('xp-transcript-'), 't.jsonl');
    writeTranscript(path, [...SONNET_CALL, call('m9', 'claude-sonnet-6', '2026-09-16T10:00:09.000Z', { input_tokens: 5 })]);
    const u = transcriptUsage(readFileSync(path, 'utf-8'))!;
    expect(u.model).toBe('claude-sonnet-5+claude-sonnet-6');
    expect(tokensOf(u)).toBe(1_001_015);
  });

  it('leaves out the calls already counted, timed from the line after the last of them; all counted is no usage', () => {
    const path = join(tempDir('xp-transcript-'), 't.jsonl');
    writeTranscript(path, [...SONNET_CALL, HAIKU_CALL]);
    const text = readFileSync(path, 'utf-8');
    expect(transcriptUsage(text, ['m1'])).toEqual({ model: 'claude-haiku-4-5-20251001', input: 0, cacheWrite5m: 0, cacheWrite1h: 1_000_000, cacheRead: 2_000_000, output: 0, durationMs: 0 });
    expect(transcriptUsage(text, ['m1', 'm2'])).toBeUndefined();
  });

  it('returns undefined when the transcript holds no API call with a model and an id', () => {
    const path = join(tempDir('xp-transcript-'), 't.jsonl');
    writeTranscript(path, [SONNET_CALL[0], { type: 'assistant', timestamp: '2026-09-16T10:00:00.000Z', message: { usage: { input_tokens: 5 } } }]);
    expect(transcriptUsage(readFileSync(path, 'utf-8'))).toBeUndefined();
  });
});

describe('usageAt', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads a transcript\'s text and warns, with no usage, on none read', () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const path = join(tempDir('xp-usage-'), 'agent-a1.jsonl');
    writeTranscript(path, SONNET_CALL);
    expect(usageAt(path, readFileSync(path, 'utf-8'))).toMatchObject({ model: 'claude-sonnet-5' });
    expect(usageAt(path, readFileSync(path, 'utf-8'), ['m1'])).toBeUndefined();
    expect(err).not.toHaveBeenCalled();
    expect(usageAt(join(path, '..', 'gone.jsonl'), undefined)).toBeUndefined();
    expect(err.mock.calls[0][0]).toMatch(/^warning: cannot read .*gone\.jsonl; no usage recorded\n$/);
  });
});

describe('usage.tsv round trip', () => {
  const row = { ts: '2026-09-13T10:00:00.000Z', brief: '01-x', step: 'work', status: 'FAIL' as const, model: 'claude-haiku-5-5', input: 1000, cacheWrite5m: 100, cacheWrite1h: 0, cacheRead: 100, output: 200, durationMs: 5000 };

  it('appends one line per row with the brief, the tokens by kind and the model id, and reads them back in order', () => {
    const cwd = tempDir('xp-usage-');
    appendUsageRow(cwd, row);
    appendUsageRow(cwd, { ...row, ts: '2026-09-13T10:05:00.000Z', status: 'PASS', model: 'codex default' });
    expect(readFileSync(join(cwd, '.xp', 'usage.tsv'), 'utf-8')).toBe(
      '2026-09-13T10:00:00.000Z\t01-x\twork\tFAIL\tclaude-haiku-5-5\t1000\t100\t0\t100\t200\t5000\n' +
      '2026-09-13T10:05:00.000Z\t01-x\twork\tPASS\tcodex default\t1000\t100\t0\t100\t200\t5000\n',
    );
    const back = readUsageRows(cwd);
    expect(back[0]).toEqual(row);
    expect(back[1]).toEqual({ ...row, ts: '2026-09-13T10:05:00.000Z', status: 'PASS', model: 'codex default' });
    expect(tokensOf(back[0])).toBe(1400);
  });

  it('reads [] when the file does not exist, and skips a line of another width', () => {
    const cwd = tempDir('xp-usage-');
    expect(existsSync(join(cwd, '.xp', 'usage.tsv'))).toBe(false);
    expect(readUsageRows(cwd)).toEqual([]);
    mkdirSync(join(cwd, '.xp'));
    writeFileSync(join(cwd, '.xp', 'usage.tsv'), '2026-09-13T10:00:00.000Z\twork\tFAIL\thaiku\t1200\t5000\t0.5\n');
    appendUsageRow(cwd, row);
    expect(readUsageRows(cwd)).toEqual([row]);
  });
});
