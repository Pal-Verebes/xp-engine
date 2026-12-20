---
name: build
description: Use when the person wants a workflow built ("lets build a workflow", "can you automate this for me"), or hands you a design made elsewhere for work that comes back and that AI does in part ("build this <file>"), whatever the design calls itself: load this before you write any code for it. Guides them from their problem to a design of a few lines and one yes, has it built, and shows its first result.
---

# Build a workflow

The person knows their problem, not this engine. They show the problem, say yes once, look at the first result; everything else you work out and propose. Read `${CLAUDE_PLUGIN_ROOT}/skills/build/page.md` first: what a workflow here can do, what its design must answer. It is for you: its words (gate, brief, sandbox, mark, copy) stay out of what you say. `CASES` below is `node "${CLAUDE_PLUGIN_ROOT}/skills/build/cases.mjs"`; run every command in the folder the person opened, one a call.

## 1. One question

Your first words are this line, in the person's language, with nothing about it before: "xp-engine enables workflows on three principles: deterministic wherever possible, completely auditable, and zero trust: no AI agent is taken at its word, every step is checked." Then ask: "Where does the problem lie? Show me a folder or some files. The more real examples lie there, with what came out of them, the better; one is enough to start." If they already said where, do not ask. Never ask a second question: what you can look up, look up; what you cannot, choose, and name it as your choice.

They bring a design: take it for yours, fill from the project what the page asks and it lacks, and go on with 3, naming what you filled and what cannot be done here.

## 2. Look

- What you open is read by a model off their computer, and so is what the workflow's agents read. They said it must not leave: say so before you open anything, and ask.
- A case is one real example: what came in and, for a past one, what came out. Find where they lie and, by the names alone, which still wait for their answer. Give the workflow a short name, for the kind of work, and before you open any case run `CASES hold <name> "<folder of the cases>" "<each one still waiting>"...`. It names the ones you may read. Cases that lie in no folder (in the project's history, say) you lay out in your scratch folder, never beside or in the project. Some may be held back for an honest figure later: never look for them or name them to anyone; write down only how many.
- Read three to five of the named ones that are as unlike as you can find: what came in, what came out, what it touched. Then what in the project can already tell good from bad: its own checks, rules, scripts. Read those, run none.
- Is a workflow the answer? Not when the work will not come again, when somebody waits for each answer while it is made, or when it must start by itself. Then design nothing: say so kindly with the reason, what would help instead, and what you can do for them now. Delete the `.xp-engine/workflows/<name>/` you made.
- It needs git, and podman or docker when it runs any code of the project's: `command -v git podman docker`. One is missing: say so now, with how to install it, before any design.

## 3. Propose

Write the design to `.xp-engine/workflows/<name>/design.md`, every question of the page answered: for every input of its kind, never only the one you try it on. Then show the person at most twelve short lines, in their words:
- what you saw: how many examples, of what kinds, which you read, and how many you keep aside for an honest test when they say "prove it" (never which)
- each step: what it does, and how we know it is done
- what they hold in their hands at the end, and what nobody will have checked
- at most three choices of yours they might have made otherwise
- what you try it on first: an example still waiting for its answer, else a past one, to lay beside what came out then
- how long, told apart: without code of the project's, about 12 minutes to build and 3 for the first result; with it, about 25 and 10, and that its tools are put once into a container of some hundred megabytes, so that nothing of it runs on their computer itself

End with the one question: "Shall I build this?" A correction: change the design, say in a line what changed, and take it as the yes unless they asked something or a step changed beyond their words: then show the steps again and ask. "You decide" is a yes.

## 4. Build, and the first result

Say a line to the person each time one of these is done.
1. Start one agent (general-purpose, model opus, effort medium): "Read ${CLAUDE_PLUGIN_ROOT}/skills/build/builder.md and do it. The project: <its full path>. The workflow: <name>. First case: <which>." Wait for it; do nothing of its work.
2. With code it ends twice, minutes apart. `CONTAINER`: the project's own checks run. Tell them, send the same agent "go on", once, and wait again, for many minutes: never hurry it or ask for a word. `READY` comes last. In one message tell them in two lines what was built, every way out an agent may claim past a check, and of its checks only what the agent says it saw; a host a run may reach that the design did not name is theirs to allow, so ask in that message, before any run. Without `READY` nothing is run.
3. The first result is a real run: use the skill `xp-engine:run` on that case.
4. The run stopped: send the builder the path of the file that says why, unread, and when it is ready run the case anew. At most twice; then tell the person where it stands and what you would change in the design.
5. Finished: what the run says is their first result. For a past case name the file with what came out then, to lay beside it. Three ways on, in one line: take it, say what should be otherwise, or run it on the next one.
