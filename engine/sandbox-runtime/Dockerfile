FROM node:24-bookworm-slim
WORKDIR /opt/agentgate

COPY package.json package-lock.json ./
COPY engine/package.json engine/package.json
COPY sandbox/package.json sandbox/package.json
COPY frontend/package.json frontend/package.json
COPY demo-fixtures/package.json demo-fixtures/package.json
RUN npm ci --ignore-scripts --workspace @agentgate/engine --include-workspace-root

COPY engine/sandbox-runtime/runner.mjs engine/sandbox-runtime/vitest.config.mjs ./
USER 65532:65532
ENTRYPOINT ["node", "/opt/agentgate/runner.mjs"]
