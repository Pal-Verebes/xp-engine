// In the box: each harness's clean of the home into a fresh stage (`1` after it when stopped); harness texts on stdin; one stderr line per failing harness, the others go on.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { harnesses } from './harness.js';
import { loadTexts } from './own-harness.js';

const [home, stage, stopped] = process.argv.slice(2);
// The stage made afresh: whatever the agent left at its name (a file, a read-only folder) goes first.
spawnSync('chmod', ['-R', 'u+rwx', stage], { stdio: 'ignore' });
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage);
await loadTexts(JSON.parse(readFileSync(0, 'utf-8')) as [string, string][]);
for (const h of harnesses()) {
  try { h.sandbox.clean(home, stage, stopped === '1'); } catch (e) { process.stderr.write(`${h.name}: ${(e as Error).message}\n`); }
}
