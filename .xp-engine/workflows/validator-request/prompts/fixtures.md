# Write the fixtures for the requested locale

A written request asks for a country `isPostalCode` does not know. Your one job: turn it into
the test fixture that will later judge the pattern. You write no pattern and see none.

Add exactly one block to the `isPostalCode` fixtures array in `test/validators.test.js`, after
the last block, in the form of the blocks already there:

```
      {
        locale: 'XX',
        valid: [
          '...',
        ],
        invalid: [
          '...',
        ],
      },
```

- Every code and non-code the request gives belongs in one of the two lists, in the exact
  spelling the request uses: a code it calls good in `valid`, one it calls bad in `invalid`.
- Add the forms the request describes in prose but does not spell out: the ends of a range, a
  spelling it says is accepted, a shape it says is not. At least four of each; more where the
  request gives more.
- Put in `invalid` what sits just outside the rule — one digit too many, one too few, the
  character the request rules out, a near miss of a range end. Not `'asdf'` alone.
- Change no other block, and no other file. Do not touch `src/`, the README, or the generic
  `'any'` test below the array. A small change is better than a large one.

Leave in `xp-run/$BRIEF_NAME.fixtures.md` a line or two: the locale, how many codes, and what you
read out of the prose that the request did not spell out.

If the check names an example of the request that is in neither list and no code of yours can
sensibly hold it - it names a province number, say, not a code - write one line
`<the token>: <why it is no code>` in `xp-run/$BRIEF_NAME.exceptions.txt`, and the check takes it.
Use it only for that; do not bend a good fixture to get past a check.

You are done when `fixtures-ok` exits 0.
