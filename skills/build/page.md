# Designing a workflow for xp-engine

For Claude, or whatever tool designs; the person never needs to read it. The design is one file. The builder fills a gap and says so; it stops only with no real case, or when nothing could tell good from bad.

## What you can count on

- Steps run in order, their number fixed in the design. A step is one agent with one task, or a command without an agent.
- **An agent reads, searches and edits files; it runs no command and has no network.** What only a command can do (format, regenerate, remove a file, run the tests) the step's check does, before it judges.
- A step is done when its check, a command, exits 0. What the agent says about its work counts for nothing, and no agent can change the check that judges it.
- A failed check goes back to the agent with its message: three tries, three more on a stronger model, then the run stops and can go on from there. A check that refuses a good result does harm too: the agent bends the result until it passes.
- A second agent that may only refuse is a step of its own. The run never goes back, so a refusal is followed by one repair step, and what is still refused then is told to the person.
- A run starts from one input file, of any kind, and works in a copy of the folder, unsaved work included. The person's folder stays as it is until they take the result: the changed files, all or none. They commit, the run does not; "a branch" or "a commit" is nothing to promise.
- **The project's own code runs in a container, never on the person's computer.** Its tools are installed there once, over the network; a run has no network but the hosts you name. A job that only reads and writes text needs no container.
- The copy has no history: a job that must read the project's past commits cannot.

## What it does not do

- Ask anything during a run, or start by itself.
- Make as many steps as the data needs.
- Send, pay or delete for anyone. It prepares, the person acts.

## What the design must answer

1. **The job:** what comes in (one file a run: what it holds, how it is named), what comes out, in exactly the form of theirs (encoding, line endings), what the person holds at the end.
2. **The cases:** which you designed from, which are kept to try on, how many are held back, unnamed. For each you read: what came in, what a good result was, what it touched. Where a past one's answer lies in the project: all that a run on it must not see (it is left out before the run starts: no step of yours).
3. **Each step:** its purpose in one sentence; what it leaves and where; the command that decides, in full, or what it has to be sure of; what only a reader can judge.
4. **Unlike cases against each check:** name the case least like the others and say why each check would still take its good result.
5. **Off limits:** what must not be touched.
6. **Not checked:** what nobody will have looked at when the run says done.
7. **Your own choices**, so that the person can overrule them.

## Good designs

- What a program can work out exactly (sums, sorting, a format by fixed rules) is a command without an agent. When the check could compute the whole result, the step computes it, and no agent is needed.
- The fewest steps that do the job: every step is minutes of waiting. Start with one; add one when a case shows that its work gets forgotten, or that only a second look can tell a wrong result.
- A command checks only what it can be sure of: it is there, it is complete, it runs, nothing else changed. What was meant, only a reader can judge.
- Nobody judges their own work.
- What cannot be undone comes last, and the person does it.
