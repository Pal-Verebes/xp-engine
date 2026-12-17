import { defineConfig } from 'vitest/config';
// No CI of the machine: a sandbox is on by default here, as for a person; unset, not empty, as a child's vitest colours its output under any CI.
delete process.env.CI;
export default defineConfig({ test: { root: '.', setupFiles: ['../__tests__/helpers/cache.ts'], testTimeout: 30_000, exclude: ['node_modules', 'dist', 'fixtures/**'] } });
