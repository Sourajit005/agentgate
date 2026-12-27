import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import { promisify } from 'node:util';
import express from 'express';
import { createServer as createVite } from 'vite';
import { createApp, createSandboxRunner } from '../engine/dist/index.js';
import { requireLocalDocker } from '../sandbox/dist/docker.js';

export const root = fileURLToPath(new URL('../', import.meta.url));
const exec = promisify(execFile);

async function prepareDocker() {
  const endpoint = await requireLocalDocker();
  const docker = async (args) => (await exec('docker', ['--host=' + endpoint, ...args], {
    cwd: root, windowsHide: true, timeout: 240_000, maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, DOCKER_CONTEXT: undefined, DOCKER_HOST: undefined },
  })).stdout.trim();
  const configured = process.env.AGENTGATE_DOCKER_RUNNER_IMAGE;
  if (configured && !/^sha256:[0-9a-f]{64}$/.test(configured)) throw new Error('Invalid reviewed runner image ID.');
  if (!configured) {
    process.stdout.write('Preparing the reviewed regression image (first build may take several minutes)…\n');
    await docker(['build', '--quiet', '-f', 'engine/sandbox-runtime/Dockerfile', '-t', 'agentgate/engine-runner:dev', '.']);
  }
  const image = await docker(['image', 'inspect', '--format', '{{.Id}}', configured || 'agentgate/engine-runner:dev']);
  try { await docker(['image', 'inspect', 'node:24-alpine']); }
  catch { await docker(['pull', 'node:24-alpine']); }
  return image;
}

export async function startStack({ port = 5173, preview = false } = {}) {
  const image = await prepareDocker();
  const app = createApp({ sandbox: createSandboxRunner(image) });
  const server = createServer(app);
  server.requestTimeout = 20_000;
  const frontend = join(root, 'frontend');
  let vite;
  if (preview) app.use(express.static(join(frontend, 'dist')));
  else {
    vite = await createVite({
      root: frontend,
      server: {
        middlewareMode: true, hmr: { server },
        fs: {
          strict: true, allow: [frontend, join(root, 'node_modules')],
          deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.agentgate-runtime/**',
            '**/demo-fixtures/**', '**/.worktrees/**'],
        },
      },
    });
    app.use(vite.middlewares);
  }
  try {
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
  } catch (error) {
    await vite?.close();
    throw error;
  }
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    async close() {
      const stopped = new Promise((resolveClose) => server.close(resolveClose));
      await vite?.close();
      await stopped;
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const stack = await startStack({ preview: process.argv.includes('--preview') });
    process.stdout.write('AgentGate ready at ' + stack.url + '\n');
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void stack.close(); });
  } catch (error) {
    process.stderr.write('Startup failed. Check Docker Desktop (Linux containers), image availability and port 5173. ' +
      (error.code || error.name) + '\n');
    process.exitCode = 1;
  }
}
