# Engine guidance

- Keep Express transport, static rules, OWASP mapping, and remediation separate. Validate request shapes at the API boundary and serialize reports according to `../docs/SPEC.md`.
- Parse target TypeScript as data. Base findings on explicit rule inputs and stable ordering. Use stable rule IDs and one-based source locations. Keep OWASP IDs separate from local rule IDs.
- Generate minimal AST transformations and unified diffs scoped to the audited revision. Resolve paths within the approved source tree, reject symlink escapes, and describe limitations in verification evidence.
- Keep static analysis free of target execution, external network calls, and model dependencies. Send all authorized runtime verification to the sandbox. Use synthetic source snippets for host unit tests and redact evidence before returning it.

From the repository root, run `npm run build -w @agentgate/engine`, `npm run lint -w @agentgate/engine`, `npm run typecheck -w @agentgate/engine`, and `npm test -w @agentgate/engine` as relevant.

Run the live demo and generated regression tests only through the reviewed Docker image documented in `README.md`. The engine's Vitest unit suite may inspect generated tests and patches as data.
