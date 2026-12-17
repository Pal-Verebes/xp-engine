import { defineConfig } from 'vitest/config';
// CI=true, as GitHub and GitLab set it: the engine's sandbox off by default in every test; a test of the default deletes it.
export default defineConfig({ test: { root: '.', setupFiles: ['__tests__/helpers/cache.ts'], env: { CI: 'true' }, testTimeout: 30_000, exclude: ['**/node_modules/**', 'dist', 'skeleton/**', '.claude/**'] } });
