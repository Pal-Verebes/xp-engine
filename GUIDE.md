# xp-engine guide

The [`README`](./README.md) covers the usual way in, where you describe the work and the plugin builds the workflow for you. This guide is the reference behind it: how to run a workflow in other ways, how to write one by hand, and how the sandbox, CI and the other agent programs fit in.

## Terms

| Term | Meaning |
|---|---|
| workflow | A folder that lists steps. `xp-engine <name> <verb>` looks for it in `.xp-engine/workflows/<name>/`; any other folder is given by its path. |
| brief | One piece of work, written as a `.md` file in the workflow's `briefs` folder. A run takes the briefs in name order and is done when none is left. |
| step | One unit of work, done by an agent or by a command. Every step that passes becomes one git commit. |
| gate | The program that checks a step. It passes by exiting with 0, and when it fails, its output is what the agent is told. |
| fallback | A command that does a step the known-good way once the agent has failed too often. |
| sandbox | The container the checks run in, and the agents too except in a run's own copy, so that they see only your project. |
| mark | Your approval of a workflow on this computer, given with `xp-engine <folder> mark`. Nothing in a workflow runs before it. |

## Ways to run a workflow

The default is to run a workflow from your Claude Code session, by asking for it or with `/xp-engine:run`. The agents are subagents of your session, and they work in a copy of the project, so nothing of yours changes until you accept the result. This suits trying a workflow out, watching it and changing it as you go. The session does this with `xp-engine <name> start <file>`, which makes the copy, and then `take <copy>`, which copies the result into your project, or `drop <copy>`, which discards it.

A folder workflow can also commit straight into the project. Open a session inside the sandbox with `xp-engine <folder> session`, and start the workflow there with `/xp-engine:drive {"dir": ".", "folder": "<name>"}`. The agents are subagents of that session.

For unattended runs with no session open, use `xp-engine <folder> run` from a terminal. The engine starts its own sandbox, runs each agent as a `claude -p` process (or Codex, or opencode) and ends with a single exit code. The engine won't start `claude -p` from inside a Claude Code session, so a headless run has to start from a plain terminal.

In CI, a job calls `run` or `xp-engine-ci <name> <file>...`, typically for each new file, on a schedule or on a push. The sandbox is off there because the CI runner is already a container. You can ask the session to write the job for you; the [CI](#ci) section has the details.

`run` and `xp-engine-ci` come from a clone of this repository at a release tag, with `<clone>/bin` on your `PATH`. A headless run logs in with `CLAUDE_CODE_OAUTH_TOKEN` (which `claude setup-token` prints), with `ANTHROPIC_API_KEY`, or with a login kept in the sandbox. For the last one, run `xp-engine <folder> shell` and log in there once.

## Try the shipped example

The engine ships a small workflow called `hello` in `folders/hello`. It consists of `workflow.json` (the steps), `prompts/` (what each agent is told) and `gates/` (the checks), and you can copy it as a starting point for your own.

A project has to be a git repository with at least one commit and a git identity (`git config user.name` and `user.email`). Commit or stash your own changes before a run, because each step commits with `git add -A`, which includes untracked files.

```
git init demo && cd demo && git commit --allow-empty -m "Start"
mkdir -p briefs && printf '# Greet\n\n## Ask\nGreet the reader in three short lines.\n' > briefs/greet.md
git add briefs && git commit -m "Add a brief"
```

Then, in Claude Code, run `/xp-engine:drive {"dir": ".", "folder": "hello"}`.

The first time, it stops with `the sandbox is not running: … session`. Paste the line it prints into a terminal. (The commands in this guide are POSIX shell; on Windows, use Git Bash.) This builds the container image, which takes a few minutes the first time, and opens a Claude Code session inside the container. Log in there once and run the same `/xp-engine:drive` command again. When Claude Code asks for permission to run the workflow or to read `~/.cache/xp/`, say yes and choose to keep allowing it. Otherwise an agent can end up waiting on a question you never see.

The run leaves one commit per passing step, named `hello [greet]: <step>`, and a row per agent call in `.xp/usage.tsv`. `xp-engine hello report`, run in the sandbox session or with a clone's `bin` on your `PATH`, shows the tries, time and tokens of each step.

Unlike a workflow the plugin builds for you, `hello` commits straight into your project. Its agents have a shell, and a run in a separate copy only accepts agents without one.

## When a check fails

The agent is shown the gate's output and tries again. It gets three tries on the step's model and three more on a stronger one, and after that the step's `fallback` runs. The engine never asks you anything during a run. It stops only when something outside the step is broken. Because git is the only state, running the workflow again carries on from where it stopped.

## Write a folder workflow

Copy `folders/hello` to `.xp-engine/workflows/<name>/` and change it. Commit the folder before you run it. A run reads the workflow from the last commit, which also means that an agent's edit to the workflow never takes effect.

```json
{
  "name": "hello",
  "briefs": "briefs",
  "steps": [
    { "name": "check", "gate": "ready" },
    { "name": "draft", "prompt": "prompts/draft.md", "gate": "answer-ok", "fallback": "quote-ask" },
    { "name": "extras", "parts": [
      { "name": "summary", "prompt": "prompts/summary.md", "gate": "summary-ok", "fallback": "first-line" },
      { "name": "count", "gate": "count-words" }
    ] },
    { "name": "archive", "gate": "archive" }
  ]
}
```

This workflow has four steps:

1. `check` confirms that the brief has an Ask section.
2. `draft` has an agent answer the brief in `greet.answer.md`.
3. `extras` has an agent write a one-line summary while a command counts the words. Both land in one commit.
4. `archive` moves the brief and its outputs to `done/greet/`.

### Fields

The workflow itself has these fields:

| Field | Meaning |
|---|---|
| `name` | The prefix of each commit, `<name> [<brief>]: <step>`. It is also the workflow's identity, which keeps two workflows in one checkout from judging each other's steps. |
| `briefs` | The folder that holds the briefs. |
| `doctor` | Optional. A command that must pass before a brief's first step. |
| `sandbox` | Optional. `"sandbox": false` runs the agents in your checkout with your rights. |

A step takes one of three forms. With `name` and `gate`, a command does the work. With `name`, `prompt` and `gate`, an agent does the work and the gate checks it. With `name` and `parts`, several of either kind run at once and are committed together. An agent step can also have:

| Field | Meaning |
|---|---|
| `harness` | The program that runs the agent: `claude` (the default), `codex` or `opencode`. |
| `model` | The model for tries 1 to 3. |
| `escalation` | The model for tries 4 to 6. Without it, the harness's stronger model is used, or `model` if the harness has none. |
| `fallback` | A command that runs after six failed tries. |
| `context` | A command whose output is added to the prompt. |
| `skip` | A command that exits with 0 when there is nothing to do. No agent runs then, but the gate still has to pass on the untouched files. It is asked once, before the step is handed to an agent. |
| `agent` | `"writer"` gives the agent no shell and no network (Claude Code only). |

A try is counted each time the gate fails, except that three failures in a row leaving the same changed files count as one.

### Writers

A writer can read only the brief and the paths listed in the step's `reads`, and can change only the paths in `writes`. It may also read whatever it may write. `$BRIEF_NAME` in these paths is replaced by the brief's name. Hidden paths stay closed to it. A writer cannot list a folder or delete a file, so list the files it needs with the step's `context` command, and leave any deleting to a gate.

### Prompts

A prompt is plain text. The engine adds where to work, a few general rules, the output of `context`, the line `The brief: <path>` and, on a retry, the gate's output. If an agent has broken one of your rules twice, move the rule into the gate or drop it.

### Where commands run

Every command (`gate`, `fallback`, `context`, `skip` and `doctor`) runs in the project, with the workflow's `gates/` folder and the engine's `bin/` first on `PATH`. Each gets two variables: `BRIEF`, the absolute path of the brief, and `BRIEF_NAME`, its file name without `.md`. For `doctor`, both are empty.

With the sandbox on, the commands run in the container on the agent's work, and whatever they write is committed with the step. With it off, they run on your computer with your rights. Inside the container:

- The image has `sh`, `git`, `curl`, `node` and `python3`. Add other tools in `.xp-engine/sandbox/Containerfile`, and list the hosts a command needs to reach in `.xp-engine/sandbox/hosts`.
- Every command starts with an empty `HOME`. Keep caches such as npm's, cargo's or corepack's in the image or in an ignored project folder, or they are downloaded again each time.
- `git` sees the current brief's commits and the one before them. It cannot commit or stage.

If the first word of a gate can't be found (exit code 127), the step stops with `a command could not start: …`. This is not counted as a failure of the agent.

### A step a person decides

To have a person decide something, write a step with only a gate, and have the gate check for a file that the person writes. Until the file exists, the run stops there and shows the gate's output. The person writes the file and runs the workflow again.

### Accepting a workflow

A workflow's checks, and the project scripts they call, are programs. Nothing runs until someone accepts the workflow on this computer with `xp-engine <folder> mark`. Mark it again after every change to the workflow's folder or to `.xp-engine/`. A mark says that the workflow was accepted and hasn't changed since. It doesn't say the workflow is safe, so read a result before you use it.

### Checking without running

`xp-engine <folder> check` examines a workflow without running it. It checks the shape of the folder, the prompts, that the gates are executable and that the harnesses exist. It also confirms that the gate of every agent step starts and fails on the project as it is now, and prints what each gate said. The gates run wherever you call `check`. A workflow that needs the container is checked in a run's copy instead.

## Write a gate

A gate is a POSIX shell command. On Windows it runs in the `sh` that comes with Git for Windows, with `/` in paths.

Base the verdict on files, git and exit codes, and never on what the agent says. Judge what a file says; that it changed proves nothing. Hold the input to its documented format instead of to one example, and when something unforeseen turns up, fail cleanly instead of crashing.

A gate has to fail before the agent has done any work. One that passes on the untouched project checks nothing, and `check` reports it.

When a gate fails, its output is all the agent is told, so name the file and say what is wrong with it.

A gate has to end. There is no time limit, so run anything that might hang under `timeout`.

`git status` and `git diff HEAD` show the agent's work and nothing else. The engine's own `.xp/` folder is never listed.

A gate sees ignored files as the agent left them, so it would trust a `node_modules/.bin/check` that the agent planted. To avoid trusting them, clear them and install again: `git clean -fdXq -e '!/node_modules/' && npm ci && npm test`. `node_modules` is left out because `npm ci` empties it anyway, and if it is listed in `.xp-engine/sandbox/mounts` it can't be removed inside the container. With the sandbox off, this command also deletes your own ignored files, such as `.env`.

A gate must never write into the workflow's folder or `.xp-engine/`, and must not let project code do so. Such a change is undone and the step fails.

Leave the brief's text alone. The last step moves the brief away whole. It must not delete it or move it into an ignored folder. A step without an agent may rename the brief within its folder.

If a gate runs a formatter or linter over the whole project, leave `briefs/` out of it.

## Harnesses

A harness is the program that runs an agent. Each step names its own harness and model, so one workflow can mix them.

### Claude Code

Claude Code is the default, and the only harness that runs inside a session. When an agent stops, the gate runs straight away, so the agent can fix a failure without starting over. The models are `sonnet` first, then `opus`.

xp-engine originally ran every agent headless, with `claude -p`. Agents now run inside your Claude Code session by default, and headless runs are one option among several, so a change in how headless use is billed or allowed doesn't stop your workflows.

### Codex and opencode

These always run headless. Choose one for a step with `"harness"`, or for a whole run with `--harness`. They get only the prompt, so it has to carry every rule. A model name is passed on as written; without one, the harness uses its default. The container image needs the harness's CLI installed.

| Harness | Hosts it reaches | Login |
|---|---|---|
| Codex | `api.openai.com`, `auth.openai.com`, `chatgpt.com` | `OPENAI_API_KEY`, `CODEX_API_KEY` or `~/.codex/auth.json` |
| opencode | `opencode.ai`, `models.dev` | `~/.local/share/opencode/auth.json` |

If opencode uses another provider, add that provider's host to `.xp-engine/sandbox/hosts`.

Without the sandbox, don't restrict opencode with `"permission": {"external_directory": "deny"}`: it blocks the prompt file under `~/.cache/xp/`. Put a wrapper named `opencode` (built on bubblewrap, for example) first on `PATH` instead.

### A local model

A local model is a model id on opencode, with its provider defined in `opencode.jsonc`. For Ollama running on another machine:

```json
{"provider": {"ollama": {"npm": "@ai-sdk/openai-compatible", "name": "Ollama", "options": {"baseURL": "http://gpu-box:11434/v1"}, "models": {"qwen3:32b": {"name": "Qwen3 32B"}}}}}
```

The step then has `"harness": "opencode", "model": "ollama/qwen3:32b"`.

### Your own harness

A harness of your own is one committed file, `.xp-engine/harnesses/<name>.mjs`, and its image is built from `.xp-engine/sandbox/Containerfile`. A model served on your own computer is written as `host:<port>`. Test the harness with `xp-engine check-harness <name>`. The contract and an example are in [`CONTRACT.md`](./CONTRACT.md), under "A harness of your own".

## Tokens and the token cap

Every agent call adds a row to `.xp/usage.tsv` with the brief, the tokens by kind, the exact model id and the time. Prices are not recorded, but you can work them out from the model id and the token counts.

A workflow written in code can cap the tokens spent per brief with `cap`. A folder workflow cannot. When a brief's rows since the last stop reach the cap, the run stops with `token cap: …`, and starting it again gives the brief a new budget. A brief can go over the cap by what its last call used.

## CI

### A folder workflow with `run`

1. Clone the engine at a release tag with `git clone --branch engine-v<version> https://github.com/Pal-Verebes/xp-engine.git`, and put `<clone>/bin` on `PATH`. For cmd and PowerShell there is `xp-engine.cmd`.
2. Run `xp-engine <folder> mark` first. This way, whoever is allowed to change the branch decides what runs.
3. Run `xp-engine <folder> check` on every change to a workflow.
4. Run `xp-engine <folder> run --harness <h>` with that harness's key, on a schedule or on a merge request.

`run` exits with one of three codes:

| Exit code | Meaning |
|---|---|
| 0 | Done. |
| 1 | Stopped. This includes a run with no brief, which prints `{"halt":"nothing to do: no brief"}`, and, with the sandbox on, a harness that isn't logged in. |
| 2 | The harness is unknown or cannot run, or the sandbox could not start. |

With `CI=true` set, the sandbox is off, because the runner is already a container. A harness that isn't logged in then fails at its first call, with exit code 2.

The job has to install the harness's CLI (`npm install -g @anthropic-ai/claude-code`) and set a git identity. Claude Code running as root also needs `IS_SANDBOX=1`. Don't use `--bg` in CI, because it exits with 0 whatever happened. The engine makes the commits, and pushing them is up to your pipeline.

### Writer workflows with `xp-engine-ci`

A workflow whose agents are all writers can run directly on files with `xp-engine-ci <name> <file>...`. Each file is processed in its own copy. Afterwards the files in the checkout are changed but not committed, and `xp-result/` holds the report, a `result.patch` and, for a run that stopped, a bundle of its steps.

The checks don't get the login in their environment. That prevents accidents but would not stop an attack, so never start this job from a pull request.

You can ask the session to put a workflow in CI, and it writes such a job for GitHub or GitLab ([`skills/run/ci.md`](./skills/run/ci.md)). The job runs on each file pushed to `inbox/` and proposes the result as a pull request or merge request. It logs in with the secret `CLAUDE_CODE_OAUTH_TOKEN`, the token `claude setup-token` prints; check that your plan's terms allow this kind of automated use. GitLab needs `XP_PUSH_TOKEN` as well. The GitHub job has been run on a real runner. The GitLab job and scheduled runs have not.

### The report

`report [<since>]` prints the steps of each brief with their tries, time, tokens and model, every failed try with its reason, and any step that wasn't committed. If `<since>` is missing or is a commit git doesn't know, it shows the current brief.

On GitHub, end the job with a step that has `if: always()` and runs:

```
xp-engine <folder> report "${{ github.event.before }}" >> "$GITHUB_STEP_SUMMARY"
```

On GitLab, write a JUnit file and publish it with `artifacts: { when: always, reports: { junit: report.xml } }`:

```
xp-engine <folder> report "$CI_COMMIT_BEFORE_SHA" --junit > report.xml
```

## Team setup

Commit a `.claude/settings.json` that lists the marketplace under `extraKnownMarketplaces` and has `"xp-engine@xp-engine": true` under `enabledPlugins`. Claude Code then offers the plugin to your teammates.

## The sandbox

By default, the agents and commands of a folder workflow run in a container, on podman or docker. In a run's own copy only the commands do; its agents have no shell and work outside, limited to their step's files. [`CONTRACT.md`](./CONTRACT.md) describes the stock image and how `"sandbox": false` and `CI` behave.

Inside the container, an agent sees its project tree with a read-only `.git`. That `.git` holds the project as a single commit, or for a folder workflow, the current brief's commits and the one before them.

It also sees the paths listed in `.xp-engine/sandbox/mounts`, one per line. These are for things that git ignores but the work needs, such as `node_modules` or a local config file, and nothing is ever written to them on your computer. Files are mounted read-only. Folders are read-only on docker. On podman a folder is an overlay: writes stay in the container, where later steps can see them, but they are never committed.

The agent has a private home directory and runs as your user id, not as root. Anything a tool writes at run time therefore has to be either under `$HOME` or writable by any user (`chmod -R a+rwX <dir>` in the Containerfile). Don't install anything under `$HOME`.

The only network access is to the model's API and to the hosts named by the harness or by `.xp-engine/sandbox/hosts`. Node tools that download something need `ENV NODE_USE_ENV_PROXY=1` in the Containerfile, which requires node 22.21, or 24.5 or later.

The workflow's commands run inside the container too, from a copy of the workflow's folder that no agent can write to. The engine, its verdicts and its commits stay outside.

### A compose stack

A workflow written in code can declare a compose service that its checks need, such as a database. The engine starts it next to the sandbox, and the checks reach it by its service name. Your computer needs a compose that can read `~/.cache/xp` and, on podman, the podman API socket (see "A compose stack" in [`CONTRACT.md`](./CONTRACT.md)).

### In a session

From a terminal in the project, open a session in the sandbox with `xp-engine <folder> session`, and run `/xp-engine:drive` there. The session logs in with `CLAUDE_CODE_OAUTH_TOKEN` if it is set. Otherwise you use `/login` once, and the login is kept for the project. After a plugin update, open a new session, because a container that is already running still mounts the old plugin.

### Turning it off

Set `"sandbox": false` in `workflow.json`. The gates then rely on the agent being honest. An agent that forged a verdict, the record of what was handed to it, or the history could get unchecked work committed. For unattended runs without the sandbox, use a container or VM (such as a [dev container](https://code.claude.com/docs/en/devcontainer)) or [Claude Code's own sandbox](https://code.claude.com/docs/en/sandboxing).

## When it stops

| Message | What to do |
|---|---|
| `the sandbox is not running: … session` | Paste the printed line into a terminal in the project. |
| `no login for claude: …` | Set `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) where you start the run, or use `/login` once in the sandbox session. |
| `… is not a git repository with a commit` | Run the line it prints. |
| `… is not the repository's top` | Start from the folder it names. |
| `git has no identity to commit as` | Set `git config user.name` and `user.email`. |
| `Claude Code headless inside a Claude Code session` | `run` is for a terminal or CI. In a session, just ask for the run. |

## Limits

- With the sandbox off, an agent has your rights, and nothing stops a process it leaves running.
- With the sandbox on, each command takes one to three seconds longer.
- Docker is untested on a personal computer and has known gaps (the container's home may be owned by root, and no CPU limit applies). Use podman.
- Run only one workflow at a time in a checkout; nothing stops a second one from starting.
- Codex and opencode haven't been tried in the sandbox, and local models haven't been tried.
- On Windows outside WSL2, the engine needs Git for Windows and the sandbox cannot start, so set `"sandbox": false`.
