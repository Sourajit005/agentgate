# Sandbox guidance

- Keep container options fixed by trusted configuration. Treat image references and MCP messages as data. Use an argument array without shell interpolation for Docker calls. Deny startup if the required runtime controls cannot be enforced.
- Require disabled networking, a read-only root, all capabilities dropped, `no-new-privileges`, non-root execution, memory and CPU caps, a PID cap, and time and output bounds. Use explicit cleanup on success, error, and timeout. Never expose the Docker socket, host credentials or directories, or any listener on the host.
- Use an approved local image without declared volumes and a dedicated container per run. Use MCP over STDIO and retain only the redacted observations needed to verify compliance. Keep protocol output separate from diagnostics.
- Write deterministic checks using benign inputs and expected policy outcomes. Unit tests may exercise the runner's own configuration and transcript handling with fakes. Target execution and runtime integration checks require an authorized Docker environment with all controls active.

From the repository root, run `npm run build -w @agentgate/sandbox`, `npm run lint -w @agentgate/sandbox`, `npm run typecheck -w @agentgate/sandbox`, and `npm test -w @agentgate/sandbox` as relevant. Run `docker compose --profile audit config -q` to validate the baseline container configuration without launching a target.

Run `npm run test:integration -w @agentgate/sandbox` for baseline and patched validation in Docker. Use the explicit CI dry-run documented in `README.md` only when Docker is absent. Its simulated results do not count as compliance evidence.
