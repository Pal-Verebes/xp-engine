Read the note above against the month's figures and say whether it can stand. You
write no part of it and change no file of the person's.

The figures in bullets 1 to 4, 6 and 7 were already checked against the tables by a
program. Judge what a program cannot:

- **Bullet 5 above all.** Are the categories it names really the largest
  contributors to the monthly change in the annual rate, in the direction it says,
  in **both** CPIH and CPI? The two figure files titled "Contributions to change in
  the CPIH / CPI annual inflation rate ... between <last month> and <this month>"
  settle it: they give each division's contribution in percentage points, upward and
  downward. Read both; a category the note names must be among the largest there, in
  the direction it claims, in each. Is an offsetting effect described as the figures
  show it? Where it names something below division level, is that in the month's
  figure files, and does it say what they say?
- Does any sentence claim something this month's figures do not support?
- Is a bullet's comparison the one it says it is: the previous month in bullets 1, 3,
  6 and 7, the same month a year earlier in bullets 2 and 4?

Write your verdict to `xp-run/$BRIEF_NAME.review.md`, and nothing else anywhere:

- `taken` on the first line, alone, if the note can stand.
- `refused` on the first line, then one line a fault, each beginning `bullet <n>:`
  and naming the figure file that contradicts it.

Refuse only what the figures settle. Wording you would have put otherwise, and a
story you find less interesting than another, are not faults. You are done when
`review-ok` exits 0.
