import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The engine knows no step, agent, section, roadmap path or workflow config key; a workflow brings those.
const SRC = join(import.meta.dirname, '../src');
const FORBIDDEN = ['scaffold', 'demo', 'adversary', 'approve', 'night', 'roadmap', 'seams', 'recordingsDir', '## ', ' story', 'epic', 'rows.json', 'claim', 'tidy'];

describe('the engine is ignorant', () => {
  it.each(readdirSync(SRC).map(f => [f]))('%s names no workflow concept', (file) => {
    const text = readFileSync(join(SRC, file), 'utf-8');
    expect(FORBIDDEN.filter(word => text.includes(word))).toEqual([]);
  });
});

// Each harness is named in its own module only; harness.ts lists them by their records.
const HARNESS_WORDS: Record<string, string[]> = {
  'claude-code.ts': ['CLAUDE_', 'session_id', 'agent_transcript_path', 'sonnet', 'opus', 'haiku', 'fable', 'old_string', "'Write'", "'claude'", '--plugin-dir'],
  'codex.ts': ["'codex'", '--sandbox'],
  'opencode.ts': ["'opencode'", '--auto'],
};

describe.each(Object.entries(HARNESS_WORDS))('the engine names the harness of %s there only', (own, words) => {
  it.each(readdirSync(SRC).filter(f => f !== own).map(f => [f]))('%s', (file) => {
    const text = readFileSync(join(SRC, file), 'utf-8');
    expect(words.filter(word => text.includes(word))).toEqual([]);
  });
});
