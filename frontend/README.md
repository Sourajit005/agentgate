# Audit console

From the repository root, use Node 24 and npm 11. Run `npm ci`, then `npm run dev` with Docker Desktop running Linux containers. Open the loopback URL printed by the server. The engine serves the dashboard and its SSE API on the same origin. Startup builds the trusted workspaces and prepares the reviewed Docker images. An operator can select a reviewed regression image by setting `AGENTGATE_DOCKER_RUNNER_IMAGE` to its immutable local ID.

Run the audit to see the baseline. Expand a boundary check to inspect its structured request and response. Auto-patch applies the fixture's reviewed policy and config changes to a separate snapshot. The service builds that snapshot using a fixed COPY-only recipe and runs the same Docker suite. A generated Vitest regression runs against both revisions. The ZIP becomes available only after the baseline regression fails, the patched regression passes, and every corresponding boundary check passes. Static findings describe the original revision.

Public GitHub inputs read JavaScript, TypeScript and JSON blobs from a commit-pinned tree using the read-only GitHub API. Limits are 80 files, 256 KiB per file and 2 MB total. Config uploads are local JSON objects up to 256 KiB. Both inputs receive static analysis. Select a finding to generate and verify its individual regression in Docker. Repository inputs do not run the notes-specific boundary suite. No credentials or GitHub write access are needed.

Run `npm run build` and `npm test` at the root. The production bundle requires the local API adapter. Use `npm run preview -w @agentgate/frontend` to serve it with that adapter.
