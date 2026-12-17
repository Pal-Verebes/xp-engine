// KISS ratchet: function ≤ 50 lines, complexity ≤ 15, nesting ≤ 4, ≤ 4 params; ratchet.json overrides per file may only shrink.
import tseslint from 'typescript-eslint';
import { readFileSync } from 'node:fs';

const ratchet = JSON.parse(readFileSync(new URL('./ratchet.json', import.meta.url), 'utf-8'));

const limitRules = ({ maxLines = 50, complexity = 15, depth = 4, params = 4 }) => ({
  'max-lines-per-function': ['error', { max: maxLines, skipBlankLines: true, skipComments: true }],
  complexity: ['error', complexity],
  'max-depth': ['error', depth],
  'max-params': ['error', params],
});

export default [
  { ignores: ['dist/**', 'node_modules/**', '__tests__/**', 'fixtures/**'] },
  {
    files: ['src/**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    rules: limitRules({}),
  },
  ...Object.entries(ratchet).map(([file, limits]) => ({ files: [file], rules: limitRules(limits) })),
];
