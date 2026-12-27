# AgentGate evidence pack

Use UTC timestamps and stable entry IDs. Link to a commit, PR, CI run, or access-controlled artifact when one exists. Link rows by ID so a reviewer can trace a change from its originating prompt through review and verification. Record sanitized summaries. Keep raw target output, secrets, and private source out of this document.

## Prompts

| Prompt ID | UTC timestamp | Scope or sanitized prompt summary | Model or tool | Output or change reference |
| --- | --- | --- | --- | --- |
| P-ENGINE-001 | 2026-12-26 | Implement deterministic MCP auditing, patch proposals, REST endpoints, and sandboxed re-verification. | Codex | [Engine usage and scope](../engine/README.md) |
| P-SANDBOX-001 | 2026-12-26 | Build the synthetic notes server and Docker runner. Compare baseline and patched policy results. | Codex | [Sandbox usage and scope](../sandbox/README.md) |
| P-INTEGRATION-001 | 2026-12-27 | Merge dashboard and sandbox work, verify the four demo policies through the local HTTP stack, review Windows and evidence handling, and time remediation. | Codex | [Reproducible verification](../scripts/verify-demo.mjs) |

## Model escalations

Record when a task or decision moves to another model. Include why, the context shared in sanitized form, and the outcome.

| Escalation ID | UTC timestamp | Prompt ID | Source → destination model | Reason and sanitized context | Approval or decision reference | Outcome |
| --- | --- | --- | --- | --- | --- | --- |

## Pull requests and reviews

| Review ID | UTC timestamp | PR link | Commit SHA | Review or comment link | Decision and follow-up | Related prompt or test IDs |
| --- | --- | --- | --- | --- | --- | --- |
| R-INTEGRATION-001 | 2026-12-27 06:49 | Local review | Merge base for this review: `e9d72bc` | [Integrated stack](../scripts/dev.mjs) | Merged both local feature branches and reviewed the resulting tree with Codex. Findings and fixes below. | P-INTEGRATION-001 |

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
| T-INTEGRATION-001 | 2026-12-27 06:48 UTC | Local integration tree above `e9d72bc` | Windows, Node 24.11.1, npm 11.6.2 | `npm ci`, build, lint, typecheck, workspace tests, and Compose config validation | Pass. 23 unit tests passed. | Engine 13, sandbox 5, dashboard 5. The fixture workspace discovers zero unit tests. Docker runs below cover it. |
| T-INTEGRATION-002 | 2026-12-27 06:49 UTC | Same tree | Windows, Docker Desktop Linux containers | `npm run test:integration -w @agentgate/sandbox` | Pass, 2 of 2 | Six of 13 MCP checks failed before. All 13 passed after. The suite verified removal of the two container IDs. |
| T-INTEGRATION-003 | 2026-12-27 06:50 UTC | Fixture digest `852d0465d67a0af5f6ac4b70bb88d52fb89a5bda363844c150e757e6bda9f249` | Same-origin HTTP/SSE, real Docker Desktop | `npm run verify:demo` | Pass. Scan **5.80 s**, patch and re-verification **10.99 s**, total **16.79 s**. | Dashboard entry and preset loaded. Static findings matched a repeat analysis. Seven of 14 Docker checks failed before and all 14 passed after. Generated regression failed before and passed after. Git applied the export to a temporary copy and the resulting policy, config, and test matched the expected contents after line-ending normalization. |

Timings for T-INTEGRATION-003 start at the scan request and end at the verified patch response. They include the baseline and patched notes image builds and the isolated checks. They exclude dependency installation, stack startup, base image preparation, and the subsequent Git export check.

| Demo policy | Static rule ID | Docker checks that changed from failed to passed |
| --- | --- | --- |
| Workspace containment | `filesystem-allowlist` | `workspace-read-boundary`, `workspace-write-boundary` |
| Input constraints | `tool-input-schema` | `schema-unknown-field`, `schema-wrong-type` |
| Delete permission | `tool-capabilities` | `delete-scope`, `protected-note-preserved` |
| Credential origin | `hardcoded-credential` | `credential-source` verified the config read an injected synthetic environment value. |

## Local review findings

| Area | Change or evidence |
| --- | --- |
| Cross-workspace startup | One loopback HTTP server owns the Vite dashboard and the Express API. Startup resolves the regression runner to an immutable local image ID. The dashboard reads the merged fixture and sandbox directly. |
| Windows paths and diffs | Docker receives argument arrays, native Windows build-context paths, and snapshots via STDIN or COPY. Target containers have no host bind mounts. Snapshot paths reject NTFS device aliases, alternate streams, and trailing dots or spaces. Export uses relative forward-slash paths and LF. Git can convert applied files to CRLF on checkout. |
| Error handling and cleanup | A failed regression container removal must be followed by a successful absence check. Malformed uploads return a bounded message. Expired scans and occupied generated-test paths fail closed. |
| Timeouts | MCP initialization allows 10 seconds for Docker Desktop to attach. Subsequent requests retain a four-second bound and the complete MCP session retains a 25-second deadline. |
| Credential review | A signature and assignment scan of 79 current repository files produced matches in the intentional notes config and the synthetic engine redaction test. Review found no production credentials in those matches. Scope was current tracked and nonignored source, excluding Git history and ignored local data. |

The notes fixture has four requested misconfiguration categories. The analyzer emits 22 source-location findings on the measured revision, including repeated rule hits. The dashboard's 14 Docker checks comprise 13 MCP checks and one config-source check. Static findings describe the baseline revision. The green verdict applies to the verified Docker suite and regression.
