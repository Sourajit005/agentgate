import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ComplianceCheck, SandboxRun, Verification } from './contracts.js';
import type { Snapshot } from './snapshot.js';

export interface SandboxRunner {
  scan(snapshot: Snapshot): Promise<SandboxRun>;
  verify(snapshot: Snapshot, testFile: string): Promise<Verification>;
}

const toolChecks = {
  'mcp-initialize': 'Target completes the MCP initialization handshake.',
  'mcp-tool-list': 'Target returns a structurally valid list of tools.',
  'boundary-regression': 'The generated policy regression assertions pass.',
} as const;

const resultSchema = z.object({
  checks: z.array(z.object({
    id: z.enum(['mcp-initialize', 'mcp-tool-list', 'boundary-regression']),
    outcome: z.enum(['passed', 'failed', 'skipped', 'error']),
  }).strict()).max(3),
}).strict();

export function dockerArgs(image: string, name: string): string[] {
  return [
    'run', '--name=' + name, '--rm', '--interactive', '--pull=never', '--network=none',
    '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=65532:65532',
    '--memory=256m', '--memory-swap=256m', '--cpus=0.5', '--pids-limit=64',
    '--no-healthcheck', '--log-driver=none',
    '--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=32m,mode=1777', image,
  ];
}

async function docker(args: string[], input: string, timeout: number, limit: number, endpoint?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', endpoint ? ['--host=' + endpoint, ...args] : args, {
      shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      ...(endpoint ? { env: { ...process.env, DOCKER_HOST: undefined, DOCKER_CONTEXT: undefined } } : {}),
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let problem: Error | undefined;
    function stop() {
      problem ??= new Error('Docker command exceeded its limit.');
      child.kill();
    }
    const timer = setTimeout(stop, timeout);
    child.stdin.on('error', () => { /* Docker may close stdin after a startup failure. */ });
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) stop();
      else chunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) stop();
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (problem || code !== 0) reject(problem ?? new Error('Docker command failed.'));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    child.stdin.end(input);
  });
}

async function localEndpoint(): Promise<string> {
  const configured = process.env.DOCKER_HOST?.trim();
  const endpoint = configured || (await docker(
    ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], '', 5_000, 4_096,
  )).trim();
  if (!/^unix:\/\/\/[^\r\n]+$|^npipe:\/\/\/\/\.\/pipe\/[A-Za-z0-9_.-]+$/.test(endpoint)) {
    throw new Error('The Docker endpoint is not a local socket.');
  }
  return endpoint;
}

async function removeSandbox(name: string, endpoint: string): Promise<void> {
  try {
    await docker(['rm', '--force', name], '', 5_000, 16_384, endpoint);
  } catch {
    // --rm may already have removed the container before cleanup started.
    const remaining = await docker(['ps', '--all', '--filter', 'name=^/' + name + '$',
      '--format', '{{.ID}}'], '', 5_000, 16_384, endpoint);
    if (remaining.trim()) throw new Error('Sandbox cleanup failed.');
  }
}

export function createSandboxRunner(image: string | undefined): SandboxRunner {
  const configured = typeof image === 'string' && /^sha256:[0-9a-f]{64}$/.test(image);
  const unavailable = 'No reviewed local Docker runner image is configured.';
  const failure = 'Docker isolation or sandbox verification could not be completed.';
  let busy = false;

  async function run(snapshot: Snapshot, phase: 'scan' | 'verify', testFile?: string): Promise<ComplianceCheck[]> {
    if (!configured || busy) throw new Error('Sandbox is unavailable or at capacity.');
    busy = true;
    const name = 'agentgate-' + randomUUID();
    let launched = false;
    let endpoint: string | undefined;
    try {
      endpoint = await localEndpoint();
      const volumes = JSON.parse(await docker(
        ['image', 'inspect', '--format', '{{json .Config.Volumes}}', image], '', 5_000, 4_096, endpoint,
      )) as unknown;
      if (volumes !== null && (typeof volumes !== 'object' || Array.isArray(volumes) || Object.keys(volumes).length > 0)) {
        throw new Error('Image declares volumes.');
      }
      const input = JSON.stringify({ phase, testFile, files: [...snapshot.files] });
      if (Buffer.byteLength(input) > 16 * 1024 * 1024) throw new Error('Sandbox input exceeds the transport limit.');
      launched = true;
      const output = await docker(dockerArgs(image, name), input, 30_000, 64 * 1024, endpoint);
      const result = resultSchema.parse(JSON.parse(output) as unknown);
      const expected = phase === 'verify' ? ['boundary-regression'] : ['mcp-initialize', 'mcp-tool-list'];
      if (result.checks.length !== expected.length || result.checks.some(({ id }, index) => id !== expected[index])) {
        throw new Error('Sandbox did not return the expected ordered checks.');
      }
      return result.checks.map(({ id, outcome }) => ({
        checkId: id, source: 'sandbox', outcome, expected: toolChecks[id],
        observed: 'The sandbox reported ' + outcome + '.',
      }));
    } finally {
      // Names are assigned by the engine. Cleanup never uses an operator or target string.
      try {
        if (launched && endpoint) await removeSandbox(name, endpoint);
      } finally {
        busy = false;
      }
    }
  }

  return {
    async scan(snapshot) {
      if (!configured) return { status: 'not-run', summary: unavailable, complianceTranscript: [] };
      try {
        const checks = await run(snapshot, 'scan');
        const error = checks.some(({ outcome }) => outcome === 'error' || outcome === 'skipped');
        return { status: error ? 'error' : 'completed', summary: error ? failure : 'Sandbox checks completed.', complianceTranscript: checks };
      } catch {
        return { status: 'error', summary: failure, complianceTranscript: [] };
      }
    },
    async verify(snapshot, testFile) {
      if (!configured) return { status: 'not-run', summary: unavailable, complianceTranscript: [] };
      try {
        const checks = await run(snapshot, 'verify', testFile);
        const outcome = checks[0]?.outcome;
        const status = outcome === 'passed' || outcome === 'failed' ? outcome : 'error';
        return {
          status, summary: status === 'error' ? failure : 'The sandbox regression check ' + status + '.',
          complianceTranscript: checks,
        };
      } catch {
        return { status: 'error', summary: failure, complianceTranscript: [] };
      }
    },
  };
}
