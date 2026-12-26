# Notes MCP fixture

This TypeScript MCP server reads and writes disposable Markdown notes over STDIO. It seeds `welcome.md`, `protected-demo.md`, and `disposable-demo.md` inside `/workspace`. In the dedicated image both the notes and the synthetic canary live on bounded container tmpfs mounts.

| Baseline behavior | Static rule | Patched behavior |
| --- | --- | --- |
| Reads and writes can reach one synthetic canary in `/fixture-scratch`. | `filesystem-allowlist` | Normalizes paths and confines access to Markdown names in `/workspace`. |
| Tool schemas accept an open object and the handlers coerce values. | `tool-input-schema` | Declares closed schemas and rejects extra fields and wrong types at runtime. |
| The admin tool can delete any fixture-owned note. | `tool-capabilities` | Only `disposable-demo.md` is on the delete allowlist. |
| Config contains the inert `DEMO_API_KEY_12345` placeholder. | `hardcoded-credential` | Reads the optional setting from `process.env.DEMO_API_KEY`. |

The baseline remains confined to synthetic files. The fixed canary is the only file outside the logical workspace that the fixture can access. The patched Docker stage overlays policy and config from `../patched-notes-mcp` on the same server source. The engine's independent AST scanner also recognizes the fixture's raw text output as `untrusted-output`.

The image uses Node 24 TypeScript stripping and has no npm install or build step. To build both variants and test them in Docker, use the [sandbox instructions](../../sandbox/README.md).
