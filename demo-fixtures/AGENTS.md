# Demo fixture guidance

- Keep `notes-mcp` self-contained and deterministic for the one-click 90-second demo. Use fabricated notes and a clearly marked mock secret placeholder that cannot act as a credential.
- Limit intentional defects to the demo requirements: a missing path allowlist, overly broad tool permissions, missing input schema validation, and a hardcoded mock placeholder. Document which rule IDs the completed fixture should exercise. Keep check inputs benign.
- Keep the fixture out of app startup, deployment artifacts, and automatic host execution. Launch the fixture only as an authorized target in the locked-down Docker sandbox. Host checks may inspect source as text or AST data. They must not import or run the target.
- Do not add package lifecycle hooks, external service dependencies for the fixture runtime, real data, or offensive payloads.

From the repository root, run `npm run build -w @agentgate/demo-fixtures`, `npm run lint -w @agentgate/demo-fixtures`, `npm run typecheck -w @agentgate/demo-fixtures`, and `npm test -w @agentgate/demo-fixtures` as relevant. The build compiles trusted workspace input without launching the target. Keep the unit suite limited to source inspection and other host-safe checks.

Use the notes images through the sandbox runner and keep the outside-workspace test limited to the named synthetic canary. Keep the patched overlay in `patched-notes-mcp/` so the engine's baseline source scan does not include it.
