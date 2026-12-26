import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';

const transportLimit = 16 * 1024 * 1024;
const moduleRoot = '/opt/agentgate/node_modules';

async function request() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    total += chunk.length;
    if (total > transportLimit) throw new Error('Input limit');
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!body || !Array.isArray(body.files) || body.files.length > 2000 ||
      (body.phase !== 'scan' && body.phase !== 'verify')) throw new Error('Invalid request');
  const files = new Map();
  for (const entry of body.files) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' ||
        typeof entry[1] !== 'string' || files.has(entry[0]) || entry[0].split('/').some((part) =>
          !part || part === '.' || part === '..' || part === 'node_modules' ||
          part.includes('\\') || part.includes(':') || [...part].some((character) => character.charCodeAt(0) < 32))) {
      throw new Error('Invalid file');
    }
    files.set(entry[0], entry[1]);
  }
  return { phase: body.phase, testFile: body.testFile, files };
}

async function stage(files) {
  const root = await mkdtemp('/tmp/agentgate-target-');
  for (const [path, content] of files) {
    const target = join(root, path);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, content, { flag: 'wx', mode: 0o400 });
  }
  await symlink(moduleRoot, join(root, 'node_modules'), 'dir');
  return root;
}

function scan(root, files) {
  // The reference image supports regular STDIO Node entry points with offline dependencies.
  // Selection is fixed and doesn't interpret commands or npm scripts from the repository.
  const entry = ['server.mjs', 'server.js', 'src/server.mjs', 'src/server.js', 'index.mjs', 'index.js']
    .find((path) => files.has(path));
  if (!entry) return [{ id: 'mcp-initialize', outcome: 'skipped' }, { id: 'mcp-tool-list', outcome: 'skipped' }];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(root, entry)], {
      cwd: root, env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/tmp' }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let init = 'error';
    let tools = 'skipped';
    let length = 0;
    let buffer = '';
    let finished = false;
    function stop() {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      resolve([{ id: 'mcp-initialize', outcome: init }, { id: 'mcp-tool-list', outcome: tools }]);
    }
    const timer = setTimeout(stop, 8_000);
    function send(body) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...body }) + '\n');
    }
    child.stdin.on('error', stop);
    child.on('error', stop);
    child.on('close', stop);
    child.stderr.on('data', (chunk) => {
      length += chunk.length;
      if (length > 64 * 1024) stop();
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (finished) return;
      length += Buffer.byteLength(chunk);
      if (length > 64 * 1024) { stop(); return; }
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (!finished && newline !== -1) {
        try {
          const message = JSON.parse(buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
          if (message?.id === 1 && init === 'error') {
            const result = message.result;
            init = message.jsonrpc === '2.0' && typeof result?.protocolVersion === 'string' &&
              typeof result.serverInfo?.name === 'string' ? 'passed' : 'failed';
            if (init === 'failed') { stop(); return; }
            tools = 'error';
            send({ method: 'notifications/initialized' });
            send({ id: 2, method: 'tools/list' });
          } else if (message?.id === 2 && tools === 'error') {
            const list = message.result?.tools;
            tools = message.jsonrpc === '2.0' && Array.isArray(list) &&
              list.every((tool) => typeof tool?.name === 'string' && typeof tool.inputSchema === 'object' &&
                tool.inputSchema !== null && tool.inputSchema.type === 'object') ? 'passed' : 'failed';
            stop();
          }
          newline = buffer.indexOf('\n');
        } catch {
          stop();
        }
      }
    });
    send({
      id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agentgate', version: '1.0.0' } },
    });
  });
}

async function verify(root, testFile, files) {
  if (typeof testFile !== 'string' || !/^\.agentgate\/regression\/[a-z0-9.-]+\.test\.mjs$/.test(testFile) || !files.has(testFile)) {
    return [{ id: 'boundary-regression', outcome: 'error' }];
  }
  return new Promise((resolve) => {
    const report = join(root, '.agentgate-vitest.json');
    if (files.has('.agentgate-vitest.json')) {
      resolve([{ id: 'boundary-regression', outcome: 'error' }]);
      return;
    }
    const child = spawn(process.execPath, [
      moduleRoot + '/vitest/vitest.mjs', 'run', '--config=/opt/agentgate/vitest.config.mjs',
      '--configLoader=native', '--pool=forks', '--reporter=json', '--outputFile=' + report, testFile,
    ], {
      cwd: root, env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/tmp' }, stdio: ['ignore', 'ignore', 'ignore'],
    });
    let expired = false;
    const timer = setTimeout(() => { expired = true; child.kill('SIGKILL'); }, 18_000);
    child.on('error', () => { expired = true; });
    child.on('close', async (code) => {
      clearTimeout(timer);
      let outcome = 'error';
      if (!expired && (code === 0 || code === 1)) {
        try {
          const { readFile, stat } = await import('node:fs/promises');
          if ((await stat(report)).size > 64 * 1024) throw new Error('Report limit');
          const result = JSON.parse(await readFile(report, 'utf8'));
          // Distinguish assertion failure from failing to collect or run any test.
          if (result.numTotalTests === 1 && result.numPassedTests === 1 && code === 0) outcome = 'passed';
          if (result.numTotalTests === 1 && result.numFailedTests === 1 && code === 1) outcome = 'failed';
        } catch {
          // Keep stdout limited to fixed verdict codes.
        }
      }
      resolve([{ id: 'boundary-regression', outcome }]);
    });
  });
}

try {
  const { phase, testFile, files } = await request();
  const root = await stage(files);
  const checks = phase === 'scan' ? await scan(root, files) : await verify(root, testFile, files);
  process.stdout.write(JSON.stringify({ checks }) + '\n');
} catch {
  process.exitCode = 1;
}
