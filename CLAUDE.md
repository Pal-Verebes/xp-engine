# CLAUDE.md

xp-engine (plugin `xp-engine`, package `@xp/engine`) is the library that runs any workflow: agent steps judged by gates that read files, git and exit codes; the engine commits. `skills/` is what a person meets (build, run, improve); `skeleton/` is the worked example of a workflow in code (its own `CLAUDE.md`). Develop with `claude --plugin-dir .`.

**This file owns the working agreement.** Everything else has one home:

- Why → [`PRINCIPLES.md`](./PRINCIPLES.md); how to design a workflow → [`skills/build/page.md`](./skills/build/page.md).
- Using it → [`README.md`](./README.md) (the front door: what it is, the quick start), the reference in [`GUIDE.md`](./GUIDE.md) (a folder by hand, CI, the sandbox, error messages, limits). How, file by file → [`ARCHITECTURE.md`](./ARCHITECTURE.md); what a workflow may rely on → [`CONTRACT.md`](./CONTRACT.md).
- Engineering: tests first, no claim without its verification, debugging from the root cause, the KISS limits the lint ratchet enforces (below).

## Principles

Non-negotiable; every change preserves them.

- **Zero trust in agents.** Verification is programmatic: files, git, exit codes. An agent cannot self-report success; the engine owns every commit.
- **The engine knows no workflow.** No step, agent, section, roadmap path or workflow config key enters `src/` (`__tests__/engine-ignorance.test.ts`); nothing enters `src/` without a step that calls it. The plugin around it may carry workflows (the skills, the folders).
- **Stop only when the world breaks.** Three tiers of retries; never a question to the human mid-run.
- **Defences on evidence.** A mechanism is added after a run shows the need; its red test stays as the record of that need.
- **KISS.** Fewer concepts wins; zero runtime dependencies; the lint ratchet caps complexity at 15, nesting at 4, a function at 50 lines and 4 parameters.

## Working on the repo

- **Work arrives as a request** (`CONTRACT.md`, "Requesting an engine change") with the workflow-side test that fails. It is done when that test passes against the change.
- **[`CONTRACT.md`](./CONTRACT.md) is every workflow's promise**: it changes in the same commit as the code that changes it.
- **A fix starts from its root cause, proven by a spike**: trace the finding to its cause (`file:line`), then reproduce it red and the smallest fix green in a throwaway worktree, before any fix on the branch, where the spike's red test becomes the regression test. A finding the spike cannot reproduce is dropped with its evidence.
- **Tests first**, against real temp git repos; the only mock is the agent. Before a commit, in every package touched (`./`, `skeleton/`): `pnpm test && pnpm typecheck && pnpm lint`, then `pnpm build` (`dist/` is committed: it is the plugin). `scripts/release.sh` runs the same on a clean archive of HEAD.
- **The final review asks for KISS**: its prompt says "name any concept, file or option the change could do without"; a fresh context answers it, once per branch, never the author at every stop.
- **A stage is one plan, one branch `<stage>`, one review, one merge**, with an exit run on real agents.
- **A release bumps the `version`** in `.claude-plugin/plugin.json` and `package.json` (a test pins them equal): `claude plugin update` follows the version, not the content. The release is tagged `engine-v<version>`, only by `scripts/release.sh --tag`, never `v<version>`; workflows vendor the engine from a tag.
- **main is pushed only together with its release tag**: `git push origin main engine-v<version>`, after `scripts/release.sh --tag`; work between releases stays on local branches.
- **Commits**: subject only, imperative, at most 60 characters, no author or co-author line, no mention of an AI tool.
- **Comments**: one sentence per code part, keyword style; rationale lives in `PRINCIPLES.md` and the tests.
- **Agents never get `Write`** (it overwrites unrelated content; the engine's preamble says Edit only, Bash in place only where Read refuses a file as binary). After changing an agent or a skill, start a new Claude Code session: a plugin loads at start.
- **In session by default.** Headless only through the engine's own `xp-engine <folder> run`; never in tests (a fake runner) or scripts, and a real headless run only as an exit run, with the human's go.
- **Decide by the policy** when the docs are silent: consistency, KISS, YAGNI, cheapest to overrule, in that order, and name the rule.
