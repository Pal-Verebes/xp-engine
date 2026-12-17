import { describe, it, expect } from 'vitest';
import * as engine from '../src/index.js';

describe('the library', () => {
  it('exports what a workflow needs to run headless', () => {
    for (const name of ['drive', 'harnessPlay', 'background', 'selfCommand', 'readStdin', 'main', 'stopGate', 'shell', 'posixPath', 'lf', 'shQuote', 'ensureImage', 'userFlags', 'bounded']) expect(typeof (engine as Record<string, unknown>)[name]).toBe('function');
  });
});

describe('check', () => {
  it('is a PASS row with the note when there is no problem, a FAIL row with the problem otherwise', async () => {
    const { check } = await import('../src/index.js');
    expect(check('git', null)).toEqual({ id: 'git', status: 'PASS', message: '' });
    expect(check('git', null, 'HEAD abc')).toEqual({ id: 'git', status: 'PASS', message: 'HEAD abc' });
    expect(check('git', 'no commit', 'HEAD abc')).toEqual({ id: 'git', status: 'FAIL', message: 'no commit' });
  });
});
