# xp-engine

xp-engine turns recurring work into workflows that AI agents carry out the same way every time. It is built on three principles:

- **Deterministic wherever possible.** Whatever a program can do, a program does. Agents only handle the parts that genuinely need one.
- **Completely auditable.** Every step becomes a git commit, and every failed attempt is recorded with its reason, duration and token usage.
- **Zero trust.** No agent is taken at its word. After each step, a program checks the result by looking at files, git and exit codes. Only work that passes gets committed, and the engine makes that commit itself.

xp-engine is a Claude Code plugin. You describe the work and show a few examples, and it builds the workflow for you.

## Quick start

Install the plugin in Claude Code:

```
/plugin marketplace add Pal-Verebes/xp-engine
/plugin install xp-engine@xp-engine
```

Then open a new session in the folder where your work lives and say **let's build a workflow**. The plugin asks where the problem is; point it to a folder with real examples, ideally including the results you expect. One example is enough to start.

It studies the examples and proposes a short design: the steps, how each one is checked, and how long a run will take. Once you agree, it builds the workflow in `.xp-engine/workflows/<name>/` and runs it on one of your examples so you can judge the first result. If a workflow isn't the right tool for the job, it tells you so and builds nothing.

From there, just talk to the session: run the workflow on new input, ask for changes, keep or discard results, or have it set up a CI job.

## Safe by default

Workflows run sandboxed. Agents work on a copy of your project, isolated from the rest of your machine, and the agents of a built workflow have no shell at all: they can only read and write the files their step names. Anything that executes code, such as your project's tests, runs in a container. Apart from the workflow's own files under `.xp-engine/`, nothing in your project changes until you accept a result.

Building or changing a workflow happens in your normal Claude Code session, with the permissions you have given it there.

## Ways to run

| Where | Agents run as | Suits |
|---|---|---|
| Your Claude Code session (default) | subagents of the session | trying things out and watching each step |
| A terminal: `xp-engine <folder> run`, from a clone of this repository | `claude -p` processes started by the engine | unattended runs without an open session |
| CI (GitHub or GitLab) | `claude -p` inside the job | processing each new file, or running on a schedule |

Steps can also run on Codex, opencode or a local model. See the [guide](./GUIDE.md#ways-to-run-a-workflow) for details.

## Requirements

- Claude Code with dynamic workflows enabled (see `/config`)
- Node 22 or later, and git
- Podman, for workflows that run your project's code (text-only workflows don't need it)
- Linux, or WSL2 on Windows

Not yet tested: macOS, native Windows, Docker instead of Podman, the GitLab job and scheduled pipelines. Codex and opencode are supported but haven't been tried inside the container.

## Documentation

For people using xp-engine:

- [`GUIDE.md`](./GUIDE.md): writing a workflow by hand, CI, the sandbox, error messages and limits
- [`PRINCIPLES.md`](./PRINCIPLES.md): why it works the way it does

For agents and contributors (dense on purpose, since agents read them in full):

- [`CONTRACT.md`](./CONTRACT.md) and [`skeleton/`](./skeleton): building a workflow in code on the library
- [`CLAUDE.md`](./CLAUDE.md): the working agreement for this repository
- [`ARCHITECTURE.md`](./ARCHITECTURE.md): how the engine works, file by file
- [`skills/`](./skills) and [`agents/`](./agents): what the plugin's sessions and subagents are told

## Licence

Apache-2.0. See [`LICENSE`](./LICENSE) and [`NOTICE`](./NOTICE).
