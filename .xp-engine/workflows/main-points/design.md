# main-points

Writes the "Main points" bullet list for one month of UK consumer price inflation
figures, the way the eleven past months in this folder are written.

## 1. The job

- **In:** one text file holding a single line, the month as `YYYY-MM` (e.g. `2026-10`).
  Everything else is read from the copy of the project folder: `figures/<month>/*.csv`.
- **Out:** `main points/<month>.md` — an H1 `# Main points, <Month YYYY>` and seven
  `- ` bullets, in the order every past month uses:
  1. CPIH 12-month rate for the month, against the previous month.
  2. CPIH 1-month rate for the month, against the same month a year earlier.
  3. CPI 12-month rate, against the previous month.
  4. CPI 1-month rate, against the same month a year earlier.
  5. Which categories made the largest contributions to the monthly change in the
     annual rate, in both CPIH and CPI, and any offsetting one. This bullet names
     things below division level ("motor fuels", "clothing") and sometimes reasons
     about effects inside one division; it is the only judgement in the note.
  6. Core CPIH, with the CPIH goods and services annual rates, this month and last.
  7. Core CPI, with the CPI goods and services annual rates, this month and last.
- **In their hands:** that one file, every number in it checked against the figures,
  and the reader's verdict file saying what, if anything, it would not pass.

## 2. The cases

Twelve months lie in `figures/`. Read while designing: 2025-11, 2025-12, 2026-01,
2026-03, 2026-04, 2026-06 — with their answers in `main points/`. Kept to try on:
**2026-10**, which has figures and no answer yet. Three are held back, unnamed.

What they look like:

- **2025-11** — 14 figure files; monthly rates negative in both indices; bullet 5
  names two divisions, both downward.
- **2025-12** — 13 figure files, so the figure numbers and file numbers differ from
  every other month: tables must be found by their title line, never by file number.
- **2026-01** — bullet 2 says "while it was little changed in January 2025" where the
  year-earlier rate rounds to 0.0: direction words are not a fixed vocabulary.
- **2026-03** — bullet 5 names "motor fuels", a subclass, as the largest upward
  contributor, with clothing partially offsetting; the division figure shows only
  Transport +0.26 and Clothing and footwear -0.08.
- **2026-04** — least like the rest (246 words): bullet 5 is two clauses about an
  upward motor-fuel effect counteracted inside the transport division, and the
  services annual rates fall unusually hard (4.3% to 3.4%).
- **2026-06** — bullet 1 says "down from 3.0% the previous month" rather than naming
  the month, and bullet 6 says "unchanged from".

**Where a past month's answer lies:** `main points/<month>.md`, the file the run
writes. A run on a past month must not see it, so step 1 removes it from the run's
copy. Other months' notes stay readable — on a real new month they exist too.

## 3. The steps

### Step 1 — hide the old answer (a command, no agent)

Deletes `main points/<month>.md` in the run's copy if it is there, so that a run on a
past month and a run on a new one start alike.

Check: that path does not exist; `figures/<month>/` is unchanged; no other file
changed.

### Step 2 — write the note (agent)

Reads `figures/<month>/*.csv` and earlier months' notes for their shape, and writes
`main points/<month>.md`.

Check (one command, exits 0 or says what is wrong):

1. `main points/<month>.md` exists; it is the only file added or changed.
2. First line is `# Main points, <Month YYYY>` for the input month; exactly seven
   lines begin with `- `; nothing else but blank lines.
3. Finds the figure files by their first line, not their number: `Table 1:`,
   `Table 2:`, `Table 3:`. From them reads, for the month M:
   - Table 1: CPIH and CPI 12-month rates for M and M-1; CPIH and CPI 1-month rates
     for M and M-12.
   - Table 2: `core CPIH`, `All goods`, `All services` for M-1 and M.
   - Table 3: `core CPI`, `All goods`, `All services` for M-1 and M.
4. Bullet 1 holds exactly the two Table 1 CPIH 12-month figures, bullet 2 the two
   CPIH 1-month figures, bullet 3 and 4 the CPI pair each, bullet 6 the six CPIH
   figures from Table 2, bullet 7 the six CPI figures from Table 3 — written as
   `X.X%`. **And no other percentage appears in those bullets**, which is what
   catches an invented number.
5. Direction words, only where one of a known list appears (`rose`, `fell`, `up
   from`, `down from`, `unchanged`, `the same rate`, `slowed`, `eased`): the word
   must not contradict the arithmetic. A bullet using none of them is not refused —
   the past notes show the vocabulary is open, and a check that insists on a word
   list would only teach the writer to bend the prose.
6. Bullet 5: it exists, speaks of a contribution to the monthly change, and names at
   least one category that occurs somewhere in `figures/<month>/`. Nothing more — see
   step 3.

### Step 3 — read it against the figures (agent, may only refuse)

Judges what no command can be sure of, above all bullet 5: are the categories it
names really the largest contributors, in the direction it says, in **both** CPIH and
CPI; is an offsetting effect described as the figures show it; does any sentence
claim something the month's figures do not support. It changes no file of the
person's; it writes `.xp-engine/review.md`: `taken`, or `refused` with one line per
fault, each naming the bullet and the figure file that contradicts it.

Check: `.xp-engine/review.md` exists, begins with `taken` or `refused`, a refusal
carries at least one line naming a bullet; `main points/<month>.md` is byte for byte
as step 2 left it.

### Step 4 — repair (agent)

Nothing refused: changes nothing. Refused: changes only `main points/<month>.md` to
answer every line of the refusal.

Check: step 2's whole number check passes again; `.xp-engine/review.md` is unchanged;
if step 3 refused, the note differs from what step 2 left; if it did not, the note is
identical.

## 4. Unlike cases against each check

**2026-04** is the case least like the others. Step 2's check takes its good result:
the number check reads only bullets 1-4, 6 and 7, and that note's figures are all in
Table 1 and Tables 2 and 3; its long two-clause bullet 5, which no rule could predict,
is left to the reader in step 3, which has the transport figure in front of it.
**2025-12** would break any check keyed on file numbers, so every table is found by
its title. **2026-01**'s "little changed" is in no word list, so rule 5 passes it by
rather than refusing it. **2026-03**'s "motor fuels" is not a division, so rule 6 asks
only that a named category occur somewhere in the month's figures, and the reader
judges whether it was the right one.

## 5. Off limits

Everything but `main points/<month>.md` and `.xp-engine/review.md`. The figures are
read only; other months' notes are read only; no file is deleted outside the run's
own copy.

## 6. Not checked

Whether bullet 5 tells the most newsworthy story, or reads as the statistician would
have written it. Prose and house style anywhere in the note. Whether a month deserved
a point nobody has ever made before: the shape is taken from the eleven past months.
Nothing is checked against any source outside `figures/<month>/`.

## 7. Choices of mine

1. Seven bullets in the fixed order of every past month, numbers checked and wording
   left free.
2. A second reader for bullet 5 alone, costing a few minutes a run, because it is the
   one claim a command cannot settle.
3. The run starts from a line naming the month, and that month's existing note is
   hidden from the writer, so a past month is a fair test.

## Needs

git. No container: nothing of the project's own code runs, it is text in and text out.
