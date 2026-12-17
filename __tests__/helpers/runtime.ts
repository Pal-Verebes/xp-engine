// The fake runtime on PATH as `podman` for this test file; its calls read back per test.
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './temp-dir.js';
import { containerOf } from '../../src/sandbox.js';

const FAKE = join(import.meta.dirname, 'fake-runtime.mjs');

// The host folder the fake runtime keeps a checkout's box home in (its named volume); never the engine's host path.
export const boxHome = (cwd: string): string => join(process.env.FAKE_RUNTIME_STATE as string, `vol-${containerOf(cwd)}-home`);

export function fakeRuntime(): { calls: () => string[][]; config: (json: unknown) => void; failUp: () => void; failBuild: (stderr?: string) => void; composeEnv: () => string[]; failRm: () => void; failCp: () => void } {
  const bin = tempDir('xp-runtime-bin-');
  const state = tempDir('xp-runtime-state-');
  writeFileSync(join(bin, 'podman'), `#!/bin/sh\n: "\${FAKE_RUNTIME_STATE:=${state}}"\nexport FAKE_RUNTIME_STATE\nexec node "${FAKE}" "$@"\n`);
  chmodSync(join(bin, 'podman'), 0o755);
  process.env.PATH = `${bin}:${process.env.PATH ?? ''}`;
  process.env.FAKE_RUNTIME_STATE = state;
  const log = join(state, 'calls.log');
  return {
    config: json => { writeFileSync(join(state, 'compose-config.json'), JSON.stringify(json)); },
    failUp: () => { writeFileSync(join(state, 'compose-up-exit'), '1'); },
    failBuild: (stderr = '') => { writeFileSync(join(state, 'build-exit'), '3'); writeFileSync(join(state, 'build-stderr'), stderr); },
    failRm: () => { writeFileSync(join(state, 'rm-exit'), '125'); },
    failCp: () => { writeFileSync(join(state, 'cp-exit'), '125'); },
    composeEnv: () => JSON.parse(readFileSync(join(state, 'compose-env.json'), 'utf-8')) as string[],
    calls: () => existsSync(log) ? readFileSync(log, 'utf-8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as string[]) : [],
  };
}
