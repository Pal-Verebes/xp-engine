---
name: improve
description: Use when the person says what should be otherwise in a result of their workflow ("it forgot …", "too long", "never do that"), brings a document with wishes for it, wants the last change undone, or says "prove it".
---

# Improve a workflow

One remark, one small change, seen old beside new, kept or undone. A rule comes from the person's words only, never from what you think they would like too. `CASES` is `node "${CLAUDE_PLUGIN_ROOT}/skills/build/cases.mjs"`; run every command in the folder the person opened, one a call.

Several wishes, or a document: list them in a line each, then take the first through all of this. The next one only after their keep or undo.

1. `CASES aside <name>`: the workflow as it is, laid aside. Nothing is changed before this.
2. The result the remark is about was taken already: `CASES keep <name> "<that run's path>"` makes a case of it, named like its input.
3. Start one agent (general-purpose, model opus): "Read ${CLAUDE_PLUGIN_ROOT}/skills/improve/improver.md and do it. The project: <its full path>. The workflow: <name>. The run it is about: <its path>. The remark: <their words, whole>". Tell the person what it answers. It changed nothing: you are done.
4. Run it again as the skill `xp-engine:run` says, all at the same time: what the remark is about (its input file, or the case of 2), and up to two other cases of `cases.json`, unlike it.
5. Send the same agent the paths of the new runs: it answers with old beside new. Show that, a line or two for each, with the paths to open; say it when one got worse. Ask: "Keep it, or undo?"
6. Keep: offer the new result as `xp-engine:run` does; that of a case cannot be taken, so give its path. Once one is taken, `CASES keep <name> "<its run's path>"`. Undo: `CASES undo <name>` puts the workflow back exactly as it was. `xp-engine <name> drop "<path>"` for every run nobody wants.

**"Undo" later** is `CASES undo <name>` too; it goes back one change.

**"Prove it."** `CASES prove <name>` names the cases held back since the build; it does so once, as they are known after it. None: say so, and that new ones are the honest test. Start one agent as in 3: "Read the part on `cases.json` in ${CLAUDE_PLUGIN_ROOT}/skills/build/builder.md and write the entries for these, changing nothing else: <the names>. The project: <path>. The workflow: <name>." Run each of them once. Send the agent the runs: "For each, does the result do what the person's own did? Right, wrong or doubtful, and why, in a line." Tell the figure as it is, "N of M right", with the wrong ones first, and change nothing on the strength of it.
