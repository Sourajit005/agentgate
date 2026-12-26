# AgentGate evidence pack

Use UTC timestamps and stable entry IDs. Link to a commit, PR, CI run, or access-controlled artifact when one exists. Link rows by ID so a reviewer can trace a change from its originating prompt through review and verification. Record sanitized summaries. Keep raw target output, secrets, and private source out of this document.

## Prompts

| Prompt ID | UTC timestamp | Scope or sanitized prompt summary | Model or tool | Output or change reference |
| --- | --- | --- | --- | --- |
| P-ENGINE-001 | 2026-12-26 | Implement deterministic MCP auditing, patch proposals, REST endpoints, and sandboxed re-verification. | Codex | [Engine usage and scope](../engine/README.md) |
| P-SANDBOX-001 | 2026-12-26 | Build the synthetic notes server and Docker runner. Compare baseline and patched policy results. | Codex | [Sandbox usage and scope](../sandbox/README.md) |

## Model escalations

Record when a task or decision moves to another model. Include why, the context shared in sanitized form, and the outcome.

| Escalation ID | UTC timestamp | Prompt ID | Source → destination model | Reason and sanitized context | Approval or decision reference | Outcome |
| --- | --- | --- | --- | --- | --- | --- |

## Pull requests and reviews

| Review ID | UTC timestamp | PR link | Commit SHA | Review or comment link | Decision and follow-up | Related prompt or test IDs |
| --- | --- | --- | --- | --- | --- | --- |

## Test and verification runs

Record pass, fail, error, or skipped. For unit runs, include the number of tests executed. A discovery run with zero tests does not count as functional verification.

| Run ID | UTC timestamp | Revision or CI run link | Workspace and environment | Command or check | Result and counts | Evidence or blocker |
| --- | --- | --- | --- | --- | --- | --- |
| T-ENGINE-001 | 2026-12-26 10:29 UTC | Local working tree | Engine, Node.js 24 | `npm test -w @agentgate/engine` | Pass, 12 of 12 | Vitest contract, analyzer, patch, sandbox configuration, and API tests for P-ENGINE-001. |
| T-ENGINE-002 | 2026-12-26 10:29 UTC | Local working tree | Engine, Node.js 24 | Build, lint, and typecheck | Pass, all three commands | Commands documented in [engine guidance](../engine/AGENTS.md). |
| T-ENGINE-003 | 2026-12-26 10:30 UTC | Local working tree | Docker Desktop, Linux runner image | `node engine/scripts/demo-smoke.mjs` | Pass | MCP initialization and tool listing passed. Schema and mock credential regressions each failed on the original snapshot and passed on the patched snapshot. |
| T-SANDBOX-001 | 2026-12-26 11:07 UTC | Local working tree | Docker Desktop and two local notes images | `npm run test:integration -w @agentgate/sandbox` | Pass, 2 of 2 | Baseline failed 6 of 13 checks. Patched fixture passed all 13. Both containers were removed. |
| T-SANDBOX-002 | 2026-12-26 11:07 UTC | Local working tree | Node.js 24 with Docker CLI hidden in the test process | `node --test sandbox/integration/notes.test.mjs` with explicit CI dry-run | Pass, 2 of 2 | The simulated runs produced no Docker verdict. |
| T-SANDBOX-003 | 2026-12-26 11:07 UTC | Local working tree | Node.js 24 | Sandbox and engine unit suites | Pass, 17 of 17 | Five sandbox tests and 12 engine tests. |
