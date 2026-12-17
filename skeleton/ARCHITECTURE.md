# The skeleton workflow

The engine's worked example and test (no skill, no bin), built on [`../CONTRACT.md`](../CONTRACT.md). `src/workflow.ts` declares four steps: `check` (deterministic), `draft` (agent, with fallback), `extras` (an agent part and a deterministic part) and `archive`; the brief is the first `.md` under `briefs/`. `src/cli.ts` is `main(skeleton, argv, {})`; `__tests__/skeleton.test.ts` drives it with a scripted agent, through the fallback, and through `workflowCheck`. A workflow in code starts from this one; a folder workflow copies `../folders/hello`.
