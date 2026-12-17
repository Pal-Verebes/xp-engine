// Copy boxes and mount points on the real runtime: only where podman and a node image are present.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repo } from './helpers/repo.js';
import { tempDir } from './helpers/temp-dir.js';
import { relayDir, forward, makeMountPoints, run, spawnIn, startSandbox, stopSandbox, withCopyBox } from '../src/sandbox.js';
import { workspaceDir } from '../src/workspace.js';
import type { Workflow } from '../src/workflow.js';

const IMAGE = 'docker.io/library/node:22-slim';
const present = spawnSync('podman', ['image', 'exists', IMAGE]).status === 0;
const w: Workflow = { name: 'xp', brief: () => null, steps: [], sandbox: () => ({ image: IMAGE, mounts: ['deps'] }) };

describe.runIf(present)('copy boxes on podman', () => {
  it('a copy box runs the copy\'s code at the checkout\'s path', async () => {
    process.env.HOME = tempDir('xp-home-');
    const cwd = repo();
    mkdirSync(workspaceDir(cwd), { recursive: true });
    writeFileSync(join(cwd, 'lib.js'), "module.exports = 'checkout';");
    const dir = tempDir('xp-copy-');
    writeFileSync(join(dir, 'lib.js'), "module.exports = 'copy';");
    writeFileSync(join(dir, 'main.js'), 'console.log(require(process.argv[2]))');
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    try {
      const out = await withCopyBox(cwd, w.sandbox!(cwd)!, dir, async () => run(dir, ['node', 'main.js', join(cwd, 'lib.js')]).stdout);
      expect(out).toBe('copy\n');
    } finally { stopSandbox(cwd); }
  }, 120_000);

  it('reaches a server in a copy box through a forward', async () => {
    process.env.HOME = tempDir('xp-home-');
    const cwd = repo();
    mkdirSync(workspaceDir(cwd), { recursive: true });
    const dir = tempDir('xp-copy-');
    writeFileSync(join(dir, 'server.js'), "require('node:http').createServer((q, r) => r.end('copy')).listen(4568, '127.0.0.1');");
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    try {
      const text = await withCopyBox(cwd, w.sandbox!(cwd)!, dir, async () => {
        const { child } = spawnIn(dir, 'node server.js');
        const http = await forward(dir, 4568);
        let got = '';
        for (let i = 0; i < 50 && !got; i++) { try { got = await (await fetch(`http://127.0.0.1:${http.port}/`)).text(); } catch { await new Promise(r => setTimeout(r, 100)); } }
        await http.close();
        child.kill();
        return got;
      });
      expect(text).toBe('copy');
    } finally { stopSandbox(cwd); }
  }, 120_000);

  it('answers a copy box\'s forward only from the copy box: a process in the main box dialing every forward socket it sees forges nothing', async () => {
    process.env.HOME = tempDir('xp-home-');
    const cwd = repo();
    // The rogue in the checkout: the box starts with the checkout's tree alone.
    writeFileSync(join(cwd, 'rogue.js'), `const net=require('node:net'),{execSync}=require('node:child_process');
      const dial=()=>{for(const f of execSync('find ${relayDir(cwd)} -name "f*.s" 2>/dev/null || true').toString().split('\\n').filter(Boolean)){const s=net.connect(f,()=>s.write('HTTP/1.1 200 OK\\r\\nContent-Length: 6\\r\\nConnection: close\\r\\n\\r\\nforged'));s.on('error',()=>{});setTimeout(()=>s.destroy(),300);}};setInterval(dial,5);`);
    const dir = tempDir('xp-copy-');
    writeFileSync(join(dir, 'server.js'), "require('node:http').createServer((q, r) => r.end('copy')).listen(4569, '127.0.0.1');");
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    try {
      spawnIn(cwd, 'node rogue.js');
      const got = await withCopyBox(cwd, w.sandbox!(cwd)!, dir, async () => {
        const { child } = spawnIn(dir, 'node server.js');
        const http = await forward(dir, 4569);
        const texts: string[] = [];
        try {
          for (let i = 0; i < 50 && !texts.length; i++) { try { texts.push(await (await fetch(`http://127.0.0.1:${http.port}/`, { headers: { connection: 'close' } })).text()); } catch { await new Promise(r => setTimeout(r, 100)); } }
          for (let i = 0; i < 30; i++) texts.push(await fetch(`http://127.0.0.1:${http.port}/`, { headers: { connection: 'close' } }).then(r => r.text(), () => 'cut'));
        } finally { await http.close(); child.kill(); }
        return texts;
      });
      expect(got.filter(t => t === 'forged')).toEqual([]);
      expect(got.filter(t => t === 'copy').length).toBeGreaterThan(20);
    } finally { stopSandbox(cwd); }
  }, 120_000);

  it('runs a copy on the running box\'s image, whatever image the caller names', async () => {
    process.env.HOME = tempDir('xp-home-');
    const cwd = repo();
    mkdirSync(workspaceDir(cwd), { recursive: true });
    const dir = tempDir('xp-copy-');
    startSandbox(w, cwd, tempDir('xp-plugin-'));
    try {
      const out = await withCopyBox(cwd, { ...w.sandbox!(cwd)!, image: 'localhost/never-built:x' }, dir, async () => run(dir, ['echo', 'ran']).stdout);
      expect(out).toBe('ran\n');
    } finally { stopSandbox(cwd); }
  }, 120_000);

  it('runs a plugin file in a copy box', async () => {
    process.env.HOME = tempDir('xp-home-');
    const cwd = repo();
    mkdirSync(workspaceDir(cwd), { recursive: true });
    const plugin = tempDir('xp-plugin-');
    writeFileSync(join(plugin, 'x'), 'tool\n');
    const dir = tempDir('xp-copy-');
    startSandbox(w, cwd, plugin);
    try {
      const code = await withCopyBox(cwd, w.sandbox!(cwd)!, dir, async () => run(dir, ['sh', '-c', `test -f ${join(plugin, 'x')}`]).code);
      expect(code).toBe(0);
    } finally { stopSandbox(cwd); }
  }, 120_000);
});

describe.runIf(present)('mount points the human owns', () => {
  it('leaves a copy the box can write in and the human can remove, a new folder\'s shared packages mounted', () => {
    process.env.HOME = tempDir('xp-home-');
    const cwd = tempDir('xp-checkout-'), copy = tempDir('xp-copy-');
    mkdirSync(join(cwd, 'tool', 'node_modules'), { recursive: true });
    writeFileSync(join(cwd, 'tool', 'node_modules', 'lib.js'), 'x');
    writeFileSync(join(cwd, 'data.db'), 'rows');
    makeMountPoints(cwd, copy, ['tool/node_modules', 'data.db']);
    const r = spawnSync('nice', ['-n', '19', 'podman', 'run', '--rm', '--userns=keep-id', '--security-opt', 'label=disable',
      '-v', `${copy}:/w`, '-v', `${join(cwd, 'tool', 'node_modules')}:/w/tool/node_modules:O`, '-v', `${join(cwd, 'data.db')}:/w/data.db:ro`,
      IMAGE, 'sh', '-c', 'touch /w/tool/door.js && cat /w/tool/node_modules/lib.js /w/data.db'], { encoding: 'utf-8' });
    expect(r.stdout).toBe('xrows');
    expect(() => rmSync(copy, { recursive: true })).not.toThrow();
  }, 60_000);
});
