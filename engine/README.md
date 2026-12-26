# AgentGate engine

## Run locally

Use Node.js 24 and npm 11. From the repository root, run `npm ci`, `npm run build -w @agentgate/engine`, then `npm start -w @agentgate/engine`. The service binds to loopback on port 3030 by default. `AGENTGATE_PORT` overrides the port. Use a same-origin frontend proxy for browser requests.

`AGENTGATE_TARGET_ROOTS` lists approved local directories using the platform's path delimiter. Stage uploaded or cloned repositories beneath those roots before sending an absolute path to the engine. Keep these staging roots under operator control and prevent concurrent edits while auditing. The demo is already staged in `demo-fixtures/notes-mcp` and needs no login or additional target configuration.

## HTTP API

| Endpoint | Request | Response |
| --- | --- | --- |
| `GET /api/demo/preset` | No body | Demo ID, label, expected duration, and scan request. |
| `POST /api/scan` | `{"preset":"notes-mcp"}` or `{"path":"<absolute staged path>"}` | SSE events named `progress`, `report`, and `error`. The report event contains the `AuditReport` defined in [SPEC.md](../docs/SPEC.md). |
| `POST /api/remediate` | `{"auditId":"…","findingId":"…"}` | A `patch` containing the schema-defined `PatchResult`, and a `bundle` with the base and patched revisions, touched files, PR title, downloadable patch content, and verification flag. |

For SSE requests, submit the JSON body with `fetch` and read its response stream. The scan events report snapshot, static analysis, and sandbox progress. Remediation uses a finding from a recent audit and returns HTTP 409 if the input revision changed. Audits expire after 30 minutes or when evicted from the local cache. HTTP 422 indicates that a safe automatic rewrite was unavailable.

Remediation applies one finding's rewrite to an isolated copy. It runs the same generated Vitest test against the original and patched snapshots in separate sandbox containers. The difference is verified when the original fails and the patched snapshot passes. A patch with `bundle.patchFile.applyable: true` can be saved and checked with `git apply --unidiff-zero --check agentgate.patch` before application. Diffs containing recognized non-demo credentials are redacted and marked non-applyable. Use the proposal to guide a controlled local edit and rotate exposed credentials through the operator's normal workflow. The API does not transmit raw Docker logs or create GitHub PRs.

## Analyzer scope

The analyzer inspects JavaScript and TypeScript syntax, JSON manifests such as `mcp.json`, `.mcp.json`, `mcp-manifest.json`, `server.json`, and `manifest.json`, standalone `*.schema.json` files, and credential assignments in supported JSON and text config files. It detects common Node filesystem and subprocess APIs, MCP tool registrations, inline Zod declarations, and dynamic MCP text responses. It reads source without loading target code or contacting a model.

The manifest rules recognize `tools[]` with `inputSchema`, `capabilities`, `policy`, and `outputPolicy`. They assess declared policy. A no-finding result says nothing about shapes the rules cannot see, such as dynamic imports, closure-based policy, or schemas assembled at runtime. Automatic fixes cover supported AST shapes and static declarations. A manifest deny or sanitization declaration needs a target runtime that enforces that manifest. Source capability guards deny writes and shell operations by default. Source read guards require `AGENTGATE_ALLOWED_READ_ROOT` to identify a specific workspace-relative directory. They resolve both the configured directory and the file and require the file to stay within that directory. Use the guard on stable, read-only source and data. Source text guards bound and label untrusted text. Downstream agents must continue to treat it as data.

## Docker verification

Build the reference image from trusted AgentGate source. The Docker context whitelist excludes target repositories. Build once, then configure the engine with the local immutable image ID.

```powershell
docker build -f engine/sandbox-runtime/Dockerfile -t agentgate/engine-runner:dev .
$env:AGENTGATE_DOCKER_RUNNER_IMAGE = docker image inspect --format '{{.Id}}' agentgate/engine-runner:dev
npm run build -w @agentgate/engine
node engine/scripts/demo-smoke.mjs
```

The engine requires a local Docker socket or named pipe. It checks the reviewed image has no declared volumes and launches each operation with networking disabled, a read-only root, dropped capabilities, non-root UID and GID, bounded ephemeral storage, and memory, CPU, PID, time, and output caps. The runner receives a text snapshot over STDIN and returns fixed check IDs and verdicts. The reference image supports ordinary Node STDIO servers with one of the documented fixed entry points (`server.mjs`, `server.js`, their `src/` equivalents, or `index.mjs` and `index.js`) and dependencies already present in the image. The runtime scan checks MCP initialization and tool listing. Target checkout, dependency installation and arbitrary package scripts are outside the runner protocol. Missing runner configuration is recorded as `not-run`. Unsupported or failed sandbox runs report their limits in the report.

Run `npm test -w @agentgate/engine` for the Vitest suite. It tests detection, patch scope, redaction, the REST transport, and the published JSON contracts using synthetic inputs. Run the Docker smoke script separately to verify a live fixture.
