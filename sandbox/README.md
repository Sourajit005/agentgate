# Notes compliance runner

The runner starts a reviewed local image in a dedicated Docker container, speaks MCP over STDIO, and removes the container on exit, error, or timeout. It uses a read-only root, no networking, no capability grants, no new privileges, a numeric non-root user, 256 MiB of memory, half a CPU, and a PID limit. A bounded tmpfs provides each fixture's workspace and one synthetic canary. No host directories, ports, or credentials are passed to the container.

## Run the integration suite

From the repository root with Docker Desktop in Linux container mode or a local Linux Docker daemon:

```powershell
npm run test:integration -w @agentgate/sandbox
```

This builds the baseline and patched images and runs the same 13 checks against both. Provide immutable image IDs in `AGENTGATE_NOTES_BASELINE_IMAGE` and `AGENTGATE_NOTES_PATCHED_IMAGE` to reuse reviewed builds.

## Audit one fixture

```powershell
docker build --target baseline -f demo-fixtures/notes-mcp/Dockerfile -t agentgate/notes-mcp:local demo-fixtures
$env:AGENTGATE_TARGET_IMAGE_ID = docker image inspect --format '{{.Id}}' agentgate/notes-mcp:local
npm run build -w @agentgate/sandbox
npm run --silent audit -w @agentgate/sandbox
```

The CLI returns JSON with a schema-compatible `sandbox` report, a `checks` array with structured request and response evidence, and a `cleanup` record. Only fixed synthetic requests and known response verdicts appear in the evidence. Target text and Docker diagnostics are withheld. Exit code `0` means pass, `1` means compliance failures, and `2` means configuration, protocol, or cleanup error.

The runtime checks cover the MCP handshake, schema enforcement, workspace access, and delete policy. The credential check inspects baseline and patched config as text because the MCP service never displays the setting.

## CI without Docker

Only when `CI=true` and the local Docker CLI or daemon is absent, pass `--dry-run --mock-profile baseline` or `--dry-run --mock-profile patched` to the audit command. For the integration suite, set `AGENTGATE_SANDBOX_DRY_RUN=1` explicitly. The simulated evidence exercises check evaluation. The schema-compatible sandbox report stays `not-run` and its outcomes are `skipped`.
