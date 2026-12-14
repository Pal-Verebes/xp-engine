Write the "Main points" note for one month of UK consumer price inflation figures.

The month and its three tables stand above. Write `main points/<month>.md`: an H1
`# Main points, <Month YYYY>` and exactly seven bullets, each a line beginning
`- `, nothing else but blank lines.

Read the newest two or three notes in `main points/` first: they are the form, and
they show what is worth saying. The seven bullets always say, in this order:

1. The CPIH 12-month rate for the month, against the previous month.
2. The CPIH 1-month rate for the month, against the same month a year earlier.
3. The CPI 12-month rate, against the previous month.
4. The CPI 1-month rate, against the same month a year earlier.
5. Which categories made the largest contributions to the monthly change in the
   annual rate, in **both** CPIH and CPI, and any offsetting one. This is the one
   judgement in the note. The two figure files titled "Contributions to change in
   the CPIH / CPI annual inflation rate ... between <last month> and <this month>"
   give each division's contribution in percentage points: read both, and name the
   categories that stand out in both. The other figure files name what lies below
   division level, such as motor fuels. The bullet may name something below division
   level, and it may say that an effect inside one division was counteracted within
   it.
6. Core CPIH, with the CPIH goods and services annual rates, this month and last.
7. Core CPI, with the CPI goods and services annual rates, this month and last.

Bullets 1 to 4, 6 and 7 carry only figures read off this month's Table 1, Table 2 and
Table 3 — no other percentage may appear in them. Write every one as `X.X%`, and
write a negative rate as a fall of its size, as the past notes do. The wording is
yours: the past notes name the earlier month sometimes and say "the previous month"
at others, and they have no fixed word for a direction.

Leave in `xp-run/$BRIEF_NAME.notes.md` what the next reader should know: where you
took bullet 5 from, and anything you were unsure of. If a check faults bullet 5 for
naming a category that is in none of the month's figure files, and you are sure it
belongs there, add one line `exception: category <why>` to that file instead of
bending the bullet.

Touch no other file. A small, plain note beats a long one. You are done when
`note-ok` exits 0.
