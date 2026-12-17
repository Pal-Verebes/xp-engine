// A project's own overlay mount under /tmp in every kind of box, and nothing left on disk after (podman only).
import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { repo, toyBrief } from './helpers/repo.js';
import { tempDir } from './helpers/temp-dir.js';
import { containerOf, projectRun, run, startSandbox, stopSandbox, withCopyBox } from '../src/sandbox.js';
import { exportTree } from '../src/workspace.js';
import type { Workflow } from '../src/workflow.js';

const IMAGE = 'docker.io/library/node:22-slim';
const present = spawnSync('podman', ['image', 'exists', IMAGE]).status === 0;
const w: Workflow = { name: 'xp', brief: toyBrief('work'), steps: [], sandbox: () => ({ image: IMAGE }) };

// An overlay with its upper dir under /tmp, in a user namespace: the kernel refuses an upper dir on an overlay, so the box's /tmp is a volume.
const NESTED = 'd=$(mktemp -d /tmp/n.XXXXXX) && unshare -rm sh -c "mkdir $d/l $d/u $d/w $d/m && mount -t overlay o -o lowerdir=$d/l,upperdir=$d/u,workdir=$d/w $d/m && echo OK"';
// The volume at the box's /tmp.
const tmpVolume = (name: string): string => spawnSync('podman', ['inspect', '--format', '{{range .Mounts}}{{if eq .Destination "/tmp"}}{{.Name}}{{end}}{{end}}', name], { encoding: 'utf-8' }).stdout.trim();
const volumeLeft = (v: string): boolean => spawnSync('podman', ['volume', 'exists', v]).status === 0;

const home = process.env.HOME;
beforeEach(() => { process.env.HOME = tempDir('xp-home-'); });
afterEach(() => { if (home === undefined) delete process.env.HOME; else process.env.HOME = home; });

describe.runIf(present)('a nested overlay under /tmp', () => {
  it('mounts in the main box and a copy box, their /tmp gone with each box, a box never stopped included', async () => {
    const cwd = repo();
    let copy = '', second = '';
    try {
      startSandbox(w, cwd, tempDir('xp-plugin-'));
      const first = tmpVolume(containerOf(cwd));
      // A start over a box no stop removed (a crash) drops that box's /tmp too.
      startSandbox(w, cwd, tempDir('xp-plugin-'));
      second = tmpVolume(containerOf(cwd));
      expect(run(cwd, ['sh', '-c', NESTED])).toMatchObject({ code: 0, stdout: 'OK\n' });
      expect([first, second].map(volumeLeft)).toEqual([false, true]);
      const out = await exportTree(cwd, 'HEAD', dir => withCopyBox(cwd, w.sandbox!(cwd)!, dir, async () => {
        copy = tmpVolume(`${containerOf(cwd)}-${dir.split('/').pop()}`);
        return projectRun(cwd, NESTED, { dir });
      }));
      expect(out).toMatchObject({ code: 0, stdout: 'OK\n' });
      expect(copy).not.toBe('');
      expect(volumeLeft(copy)).toBe(false);
    } finally { stopSandbox(cwd); }
    expect(volumeLeft(second)).toBe(false);
  }, 120_000);
});
