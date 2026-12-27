# Audit console

From the repository root, use Node 24 and npm 11. Run `npm ci`, then `npm run dev -w @agentgate/frontend`. Open the loopback URL printed by Vite. The dev and preview commands build the trusted engine and sandbox packages automatically.

If the sandbox feature has not yet been merged into the checkout, startup reads the reviewed fixture and runner from local Git object `48352c15cf394d0dbc1bd30f9681b0cbac625a4f` into an ignored runtime cache. That commit must be present locally.

The local server adapter runs the notes demo over SSE. Docker Desktop must use Linux containers. Prepare the reviewed regression runner once with `docker build -f engine/sandbox-runtime/Dockerfile -t agentgate/engine-runner:dev .`. The demo uses the Node 24 Alpine base image. Preload it before presenting for fast startup. An operator can select another reviewed regression image by setting AGENTGATE_DOCKER_RUNNER_IMAGE to its immutable local ID.

Run the audit to see the baseline. Expand a boundary check to inspect its structured request and response. Auto-patch applies the fixture's reviewed policy and config changes to a separate snapshot. The service builds that snapshot using a fixed COPY-only recipe and runs the same Docker suite. A generated Vitest regression runs against both revisions. The ZIP becomes available only after the baseline regression fails, the patched regression passes, and every corresponding boundary check passes. Static findings describe the original revision.

Public GitHub inputs read JavaScript, TypeScript and JSON blobs from a commit-pinned tree using the read-only GitHub API. Limits are 80 files, 256 KiB per file and 2 MB total. Config uploads are local JSON objects up to 256 KiB. Both inputs receive static analysis. Select a finding to generate and verify its individual regression in Docker. Repository inputs do not run the notes-specific boundary suite. No credentials or GitHub write access are needed.

Run `npm run build` and `npm test` at the root. The production bundle requires the local API adapter. Use `npm run preview -w @agentgate/frontend` to serve it with that adapter.
