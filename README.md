# AgentGate

AgentGate audits MCP servers and produces reviewable patches with Docker verification evidence. The built-in notes demo runs locally and requires no login.

## Run on Windows

Install Node.js 24, npm 11, Git, and Docker Desktop. Start Docker Desktop in Linux container mode. From PowerShell run these three commands.

```powershell
cd D:\agentgate
npm ci
npm run dev
```

Open [the local dashboard](http://127.0.0.1:5173). Select **Run Sandboxed Security Audit**, inspect a failed transcript, then select **Auto-Patch & Re-Verify in Docker**. A verified run enables **Export Verified PR Bundle**, which downloads the diff, Vitest regression, and Markdown summary to your computer. Press Ctrl+C to stop the server.

The first launch builds the reviewed regression image and prepares the notes base image. Allow time and network access for image and package downloads before a presentation. If startup fails, check that Docker Desktop is running, its active context uses a local named pipe or Unix socket, and port 5173 is free.

## Architecture

| Component | Responsibility |
| --- | --- |
| [Frontend](frontend/README.md) | React and Vite dashboard. Streams scan and patch progress from the same loopback origin and renders redacted evidence. |
| [Engine](engine/README.md) | Express API. Snapshots source, applies deterministic static rules, creates scoped diffs, and orchestrates remediation against a separate copy. |
| [Sandbox](sandbox/README.md) | Runs the notes MCP checks over container STDIO. A second reviewed runner executes the credential probe and generated Vitest regression. Both use non-root, network-disabled containers with a read-only root and resource limits. |
| [Demo fixture](demo-fixtures/notes-mcp) | Synthetic notes server with path, input, permission, and credential policy failures. The engine builds baseline and patched images from a fixed recipe. Target containers receive no host directory mounts. |

## Reproduce the evidence

Run `npm run verify:demo` from the root. It starts the same stack on an ephemeral port, reads the dashboard and preset over HTTP, checks the baseline static findings, and compares the Docker transcripts before and after patching. It also checks that the generated diff applies with Git and that its regression fails before and passes after. The 60-second budget covers the scan request through the verified patch response, after startup and image preparation.

Run `npm test` for workspace tests, or `npm run test:integration -w @agentgate/sandbox` to verify the standalone notes suite and container teardown. See the [evidence pack](docs/EVIDENCE_PACK.md) for measured results and the [report contract](docs/SPEC.md) for the JSON records.
