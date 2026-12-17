// Temp directory that removes itself after its test, or after its file when made outside one.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, onTestFinished } from 'vitest';

// Retried, then left in the system temp dir: a folder Windows still holds is no test failure.
const remove = (dir: string): void => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); } catch { /* still held */ } };

const createdOutsideTests: string[] = [];
afterAll(() => {
  for (const dir of createdOutsideTests.splice(0)) remove(dir);
});

export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    onTestFinished(() => remove(dir));
  } catch {
    // Created at collection time or in a suite-level hook: remove after the file.
    createdOutsideTests.push(dir);
  }
  return dir;
}
