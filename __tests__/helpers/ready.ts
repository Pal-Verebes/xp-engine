// A background process a test races, waited for until it holds: never a sleep.
import { type ChildProcess } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';

// The bound of every wait: a test that waits gives itself a timeout above it.
export const BOUND_MS = 60_000;

// Polls `done` every 20 ms; past the bound, throws naming `what`.
export async function until(done: () => boolean, what: string): Promise<void> {
  for (const end = Date.now() + BOUND_MS; !done(); await new Promise(r => setTimeout(r, 20))) {
    if (Date.now() > end) throw new Error(`not within ${BOUND_MS} ms: ${what}`);
  }
}

// `start` spawns the process, which writes `marker` (as the host sees it: a box's in the workspace) once it holds; returned then.
export async function started(marker: string, start: () => ChildProcess): Promise<ChildProcess> {
  rmSync(marker, { force: true });
  const child = start();
  await until(() => existsSync(marker), `ready: ${marker}`);
  return child;
}
