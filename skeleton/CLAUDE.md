# skeleton/ — the worked example

A session here changes the engine's worked example: keep it minimal: every kind of step a workflow can declare, in four steps. The engine's [`CLAUDE.md`](../CLAUDE.md) holds the working agreement. How → [`ARCHITECTURE.md`](./ARCHITECTURE.md).

- **The engine is a dependency, not a workspace**: read [`../CONTRACT.md`](../CONTRACT.md) and `../src/workflow.ts`, nothing else of it, and never edit it. When they lack what the workflow needs, write the request the contract's last section describes, commit it alone, and stop.
- **Before a commit**: `pnpm test && pnpm typecheck && pnpm lint && pnpm build`.
