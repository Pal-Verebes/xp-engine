# Add the pattern for the requested locale

The fixtures for the new locale are already written, above this prompt. They judge you: you may
not change them. Your one job is the pattern that passes them and the README entry beside it.

- In `src/lib/isPostalCode.js`, add one key to the `patterns` object, in its alphabetical place
  among the keys. Where the shape is exactly three, four, five or six digits and nothing else,
  reuse `threeDigit`, `fourDigit`, `fiveDigit` or `sixDigit`; otherwise write the regex, anchored
  with `^` and `$`, in the style of the neighbours. Use the `i` flag where the request says small
  letters are accepted too.
- In `README.md`, add the two-letter code to the locale list of the `isPostalCode(str, locale)`
  row, in its alphabetical place. The row is one long line; change nothing else in it.
- Write the regex the request describes, not the narrowest one that happens to pass the fixtures:
  a range the request names is a range, an enumerated set is an alternation.
- `test/validators.test.js` is read-only for you. Change no other file - not `index.js`, `lib/`,
  `es/`, `validator.js`, `package.json`, no other validator, no other locale's pattern.
  A small change is better than a large one.

Leave in `xp-run/$BRIEF_NAME.pattern.md` a line or two: the pattern, what it accepts, and anything
of the request you could not express in it.

You are done when `pattern-ok` exits 0: the whole test suite and eslint run in it.
