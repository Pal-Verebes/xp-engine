// KISS ratchet for the package source. Four rules, the KISS limits in
// CLAUDE.md: functions stay under 50 lines,
// a cyclomatic complexity of 15, nesting of 4 and 4 parameters. A file that exceeds that may carry a per-file
// override at its current value in ratchet.json; an override may only ever
// shrink, never grow, and is removed once the file meets the default.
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
  { ignores: ['dist/**', 'node_modules/**', '__tests__/**'] },
  {
    files: ['src/**/*.ts', 'hooks/*.mjs'],
    languageOptions: { parser: tseslint.parser },
    rules: limitRules({}),
  },
  ...Object.entries(ratchet).map(([file, limits]) => ({ files: [file], rules: limitRules(limits) })),
];
