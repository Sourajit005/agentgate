FROM node:24-alpine AS baseline
WORKDIR /app
ENV AGENTGATE_NOTES_LAYOUT=fixture
COPY notes-mcp/package.json notes-mcp/server.mjs notes-mcp/server.mts notes-mcp/config.mts notes-mcp/policy.mts ./
USER 65532:65532
ENTRYPOINT ["node", "/app/server.mjs"]

FROM baseline AS patched
COPY patched-notes-mcp/config.mts patched-notes-mcp/policy.mts ./

FROM baseline AS demo
