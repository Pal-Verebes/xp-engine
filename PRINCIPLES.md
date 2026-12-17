# Principles

xp-engine is built on three principles, plus a commitment to staying small. Each section below names the source files that put it into practice, so you can check the claims against the code.

## Deterministic wherever possible

If a program can do something, a program does it. Agents are used only for the parts that need judgement, and their work is always checked by a program afterwards.

A workflow is a folder that lists its steps, and each step is checked by a gate, which can be any program. If the gate exits with 0, the step passes. If it fails, whatever it printed is passed back to the agent as feedback (`src/folder.ts`, `src/workflow.ts`).

The engine keeps no state file of its own. A step counts as done once its commit is in git, so a run that stops for any reason simply picks up where it left off the next time (`src/router.ts`).

When a step fails, the engine retries rather than asking you what to do. The agent gets three attempts on the step's own model, each time with the gate's feedback, then three more on a stronger model. If those fail too, the step's fallback, a plain command that does the job the known-good way, takes over (`src/gate.ts`, `src/step.ts`, `src/prompt.ts`).

The engine stops only when something outside the step is broken: the sandbox won't start, a tool is missing, or there is no fallback left. In those cases it stops straight away instead of spending more attempts (`src/step.ts`, `src/sandbox.ts`).

Setup problems are caught before real work starts. A headless run in the sandbox first checks that every agent program it needs is logged in, a workflow can name a `doctor` command that must pass before the first step, and a workflow written in code can begin with a ready-made step that proves the agent can be reached and can produce a commit (`src/headless.ts`, `src/folder.ts`, `src/agent-check.ts`).

## Completely auditable

Everything that happens during a run is recorded in git and in two append-only logs, and every report is built from those records alone.

The engine makes every commit itself: one per passing step, without running the project's git hooks. Agents are told never to run git, and an attempt fails if the agent changed the history, altered the brief or hid tracked files anyway (`src/commit.ts`, `src/artifacts.ts`).

Every finished step and every failed attempt is written to a log, along with the reason it failed. Every call to an agent records the tokens it used and the exact model. Prices are left out because they change; you can work them out from the model and the token counts (`src/history.ts`, `src/usage.ts`, `src/report.ts`).

## Zero trust

An agent's own account of its work counts for nothing, and no agent gets access beyond what its step needs.

A gate decides whether a step passed by looking at files, git and exit codes, never at what the agent says. The `check` command confirms that every agent step's gate actually fails on the untouched project, because a gate that passes before any work is done isn't checking anything (`src/gate.ts`, `src/workflow-check.ts`, `src/folder-check.ts`).

Agents run in a container that sees only the project and can reach only the network hosts the workflow names. In a run's own copy, where agents have no shell, they work outside it, limited by a hook to their step's files, and only the commands their steps run go into the container. Gates check an exact copy of what the agent left behind. If the container can't start, the run doesn't happen, unless the workflow switches the sandbox off or `CI=true` is set, where the CI runner is the container (`src/sandbox.ts`, `src/workspace.ts`, `src/relay.ts`).

Work that can happen in parallel is split into parts of a single step. Each part writes its own files, and they are committed together. Agents never start agents of their own (`src/parts.ts`).

## Kept small

Each step can run on a different agent program: Claude Code, Codex, opencode, or one the project defines itself. The gates never know which one did the work. A project's own definition is always read from its committed version, never from files an agent could have changed (`src/harness.ts`, `src/own-harness.ts`).

The engine itself knows nothing about any particular workflow, and a test makes sure it stays that way (`__tests__/engine-ignorance.test.ts`).

Every agent gets the same few short rules, the first being to do the simplest thing that meets the requirement. The library has no runtime dependencies, and the linter caps how complex any function can get (`src/general-rules.ts`, `package.json`, `eslint.config.js`).
