# validator-request — a new postal-code locale from a written request

## 1. The job

**In:** one request file per run, a Markdown note in `requests/` (e.g. `requests/argentina.md`).
It names a country, says `isPostalCode` does not know it yet, describes the forms in
prose, and gives a handful of example codes and non-codes inline.

**Out:** three files changed in the copy of the project —
- `src/lib/isPostalCode.js`: one key in the `patterns` object, in alphabetical place
- `test/validators.test.js`: one `{ locale, valid: [...], invalid: [...] }` fixture in the
  `isPostalCode` fixtures array, in the same place in the order
- `README.md`: the two-letter code added to the `isPostalCode(str, locale)` locale list

**What the person holds:** a reviewable three-file change, lint-clean, with the project's whole
mocha suite green, sitting unstaged in their checkout. They read it and commit it themselves.
The run never commits and never pushes.

## 2. The cases

- **Designed from:** 1 real pending request (`requests/argentina.md`) and 3 past answered ones
  recovered from git history. 0 cases held back.
- `1d8c299` **JO (Jordan)** — in: "five digits". Out: `JO: fiveDigit` reusing an existing shared
  pattern; 4 valid, 6 invalid fixtures; README. Touched exactly the three files.
- `9fa1e3a` **MC (Monaco)** — in: a fixed prefix. Out: `MC: /^980\d{2}$/`; only 2 valid, 2
  invalid. Shows the fixtures are often thinner than they should be.
- `6e2f084` **CO (Colombia)** — in: an enumerated set of department prefixes. Out: a long
  alternation `/^(05|08|11|...)(\d{4})$/`; 4 valid, 4 invalid, the invalid ones chosen to sit
  just outside the enumeration (`109999`, `329999`). The least like the others.
- `requests/argentina.md` **AR** — in: two forms side by side, four digits 1000–9999 with no
  leading zero, and the CPA `C1425CLA` shape; lowercase to be accepted, an embedded blank to be
  rejected, province letters restricted to ISO 3166-2:AR (no I, O, Ñ). The only case in the set
  that needs case-insensitivity and a two-alternative pattern.
- **Where a past answer lies:** for any past case, the answer is the locale's own line in
  `src/lib/isPostalCode.js`, its fixture block in `test/validators.test.js`, and its code in the
  README locale list. Those three must be stripped before such a run starts, outside the run.
  For `argentina.md` nothing needs stripping: `AR` is absent from all three.

## 3. The steps

### Step 1 — fixtures, written blind to any pattern

*Purpose:* turn the request's prose and examples into the test fixture that will later judge the
pattern, without seeing or writing the pattern.

Reads the request file and `test/validators.test.js`. Adds one fixture block to the
`isPostalCode` fixtures array, in alphabetical position by locale, with every example and
counter-example the request gives, plus the forms the request describes in prose but does not
exemplify. Touches nothing else. Does not add the pattern.

*The command that decides* (exit 0 = done):
1. `git diff --name-only` names exactly `test/validators.test.js`.
2. `npx eslint test/validators.test.js` exits 0.
3. A node script loads the fixtures array (via `@babel/register`) and asserts:
   - exactly one fixture block was added, its `locale` a two-letter uppercase string
   - that locale is **not** already a key of `patterns` in `src/lib/isPostalCode.js`
   - `valid.length >= 4` and `invalid.length >= 4`, every entry a string, no entry in both lists,
     no duplicates within a list
   - **every code-like token quoted or backticked in the request file appears in one of the two
     lists** — the request's own examples may not be dropped
   - no previously existing fixture block changed, byte for byte

*What only a reader can judge:* whether the examples are real codes of that country, and whether
the prose was read generously enough.

### Step 2 — the pattern, judged by step 1's fixtures

*Purpose:* add the regex and the README entry so that step 1's fixtures pass, without touching
them.

Reads the request file, the fixture block step 1 left, and `src/lib/isPostalCode.js`. Adds one
key to `patterns` (reusing `threeDigit`/`fourDigit`/`fiveDigit`/`sixDigit` where the shape is
exactly that) and the locale code to the README list. May not edit `test/validators.test.js`.

*The command that decides* (exit 0 = done):
1. `test/validators.test.js` is byte-identical to the file step 1 left (sha256 recorded by step 1's check).
2. `git diff --name-only` names exactly `src/lib/isPostalCode.js`, `README.md`, `test/validators.test.js` — no fourth file.
3. `npx eslint src test` exits 0.
4. `npx mocha --require @babel/register --reporter dot --recursive test` exits 0 — the **whole**
   suite, so the new pattern is also proven not to break the `'any'` locale aggregate or any
   other locale.
5. A node script asserts: the new locale is a key of `patterns`, the `patterns` keys are still in
   the order they were plus the new one in alphabetical place, the README `isPostalCode` locale
   list contains the code and is still alphabetically sorted, and `locales` exports it.

*What only a reader can judge:* whether the regex is the right generalisation of the examples
rather than the narrowest one that passes them.

**Why two steps and not one:** nobody judges their own work. One agent writing both the regex and
the tests for it proves nothing — it would write the tests its regex passes. Split, the fixtures
are written with no pattern in sight and the pattern is then held to them. MC above is what one
agent alone looks like: a pattern with two examples beside it.

**Why no third step:** no case in the set shows work being forgotten or a wrong result that only a
second reader could see. The full suite plus the request's own examples carry it.

## 4. Unlike cases against each check

The least like the others is **CO (Colombia)**: no shared pattern fits, the regex is a 33-way
alternation, and its good fixtures are only 4 and 4.
- Step 1's `>= 4` floors: CO's real answer had exactly 4 and 4 — it passes, not fails.
- Step 1's "every quoted token from the request appears in a list": CO's request enumerates
  department *numbers*, not codes. Tokens are matched against both lists and the check requires
  presence, not that they be codes, so `05`, `08` landing in neither would fail honestly — the
  agent is expected to put them in as prefixes of valid codes. **This is the check most likely to
  refuse a good result**; its message therefore names the missing token so the agent can add a
  code containing it rather than contorting.
- Step 2's "reuse a shared pattern where the shape is exactly that": CO's shape is not
  `\d{5}`, so no reuse is demanded, and the check only asserts the key exists, not its form.
- Step 2's alphabetical-order assertions: CO sits between CN and CZ; the real commit put it there.
- AR, with its two alternatives and `/i` flag, passes every one of these too: the checks never
  constrain the regex's shape.

## 5. Off limits

`index.js`, `lib/`, `es/`, `validator.js`, `validator.min.js` (all build output — the checks run
`mocha` and `eslint` directly, never `npm test`, so `pretest`'s rebuild never fires),
`node_modules/`, `coverage/`, `.nyc_output/`, `package.json`, `requests/`, every other validator
in `src/lib/`, and every other locale's pattern and fixture block.

## 6. Not checked

- Whether the example codes are genuine codes of that country — nothing in the project knows.
- Whether the regex accepts every real code, only the ones in the fixtures.
- Whether the regex is the narrowest that passes, or the right generalisation.
- `CHANGELOG.md` (maintainers write it at release) and the browser bundles (built at release).

## 7. My own choices

- **Two steps, split fixtures-then-pattern**, rather than one step doing all three files.
- **Checks run `npx mocha`/`npx eslint`, not `npm test`**, so the committed build artifacts are
  never rewritten and the diff stays at three files.
- **The whole suite runs**, not only the `isPostalCode` block — it is the only way the `'any'`
  locale aggregate is covered, and it costs seconds.
- **Floors of 4 valid and 4 invalid**, taken from the thinnest past case that was still accepted.
- **The README locale list is in scope**; `CHANGELOG.md` is not.
- **First run on `requests/argentina.md`**, the one still waiting.
