// The disk's free space, the one thing faked here.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { repo } from './helpers/repo.js';
import { boxHome, fakeRuntime } from './helpers/runtime.js';
import { diskProblem, homeDir, sandboxChecks, startSandbox, stopSandbox } from '../src/sandbox.js';
import { tempDir } from './helpers/temp-dir.js';
import type { Workflow } from '../src/workflow.js';

const GB = 1024 ** 3;
// Free bytes; 1 GB while `held` exists (an old home a stop frees).
const disk = vi.hoisted(() => ({ free: 0, held: '' }));
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, statfsSync: (p: string) => ({ ...fs.statfsSync(p), bsize: 1, bavail: disk.held && fs.existsSync(disk.held) ? 1024 ** 3 : disk.free }) };
});

const w: Workflow = { name: 'xp', brief: () => null, steps: [], sandbox: () => ({ image: 'localhost/xp-engine-sandbox:9', build: '/x/sandbox' }) };
let runtime: ReturnType<typeof fakeRuntime>;
beforeEach(() => { runtime = fakeRuntime(); disk.held = ''; });

describe('the free disk, before a build', () => {
  it('fails the sandbox row under 5 GB free and builds nothing', () => {
    disk.free = 4.9 * GB;
    const [row] = sandboxChecks(w, repo());
    expect(row).toMatchObject({ id: 'sandbox', status: 'FAIL' });
    expect(row.message).toMatch(/^4\.9 GB free on the disk of \/.+, under the 5 GB a box's image needs: free some first$/);
    expect(runtime.calls().filter(c => c[0] === 'build')).toEqual([]);
  });

  it('starts no box that needs a build under 5 GB free', () => {
    disk.free = 1 * GB;
    expect(() => startSandbox(w, repo(), tempDir('xp-plugin-'))).toThrow(/^1\.0 GB free on the disk of /);
    expect(runtime.calls().filter(c => c[0] === 'run' || c[0] === 'build')).toEqual([]);
  });

  it('refuses nothing once the image is built, whatever the disk', () => {
    const cwd = repo();
    disk.free = 10 * GB;
    sandboxChecks(w, cwd);
    disk.free = 1 * GB;
    expect(sandboxChecks(w, cwd)).toEqual([{ id: 'sandbox', status: 'PASS', message: 'podman localhost/xp-engine-sandbox:9' }]);
    expect(() => startSandbox(w, cwd, tempDir('xp-plugin-'))).not.toThrow();
    stopSandbox(cwd);
  });

  it('measures after the stop has freed the old home', () => {
    const cwd = repo();
    disk.free = 10 * GB;
    disk.held = join(boxHome(cwd), 'go');
    mkdirSync(disk.held, { recursive: true });
    expect(() => startSandbox(w, cwd, tempDir('xp-plugin-'))).not.toThrow();
    stopSandbox(cwd);
  });

  it('passes from 5 GB free', () => {
    disk.free = 5 * GB;
    expect(diskProblem(repo())).toBeNull();
    expect(sandboxChecks(w, repo())).toEqual([{ id: 'sandbox', status: 'PASS', message: 'podman built localhost/xp-engine-sandbox:9' }]);
  });
});
