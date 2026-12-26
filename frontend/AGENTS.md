# Frontend guidance

- Use React and strict TypeScript with Vite and Tailwind. Keep API data handling separate from presentation and use the contracts in `../docs/SPEC.md`.
- Render findings, transcript text, source paths, and diffs as untrusted plain text. Validate any evidence links before rendering them. Keep Docker, credentials, target execution, and filesystem access behind the server boundary.
- Keep severity, compliance outcomes, and verification states distinguishable without color. Provide labels and keyboard access for interactive controls. Show skipped or inconclusive verification explicitly.
- Use synthetic reports for unit tests. Never bundle target code or real audit artifacts with the dashboard.

From the repository root, run `npm run dev -w @agentgate/frontend` for Vite. Run `npm run build -w @agentgate/frontend`, `npm run lint -w @agentgate/frontend`, `npm run typecheck -w @agentgate/frontend`, and `npm test -w @agentgate/frontend` as relevant.
