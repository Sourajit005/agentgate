import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

export const immutableImage = /^sha256:[0-9a-f]{64}$/;
const containerName = /^agentgate-notes-[0-9a-f-]{36}$/;
const localEndpoint = /^(?:unix:\/\/\/[^\r\n]+|npipe:\/\/\/\/\.\/pipe\/[A-Za-z0-9_.-]+)$/;
const writable = 'rw,nosuid,nodev,noexec,size=4m,uid=65532,gid=65532,mode=0700';

export class DockerAbsent extends Error {}

class DockerFailure extends Error {
  constructor(readonly diagnostic: string) {
    super('Docker command failed.');
  }
}

export function createArgs(image: string, name: string): string[] {
  if (!immutableImage.test(image) || !containerName.test(name)) throw new Error('Invalid image ID or runner name.');
  return [
    'create', '--name=' + name, '--interactive', '--pull=never', '--network=none',
    '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--memory=256m',
    '--memory-swap=256m', '--cpus=0.5', '--pids-limit=64', '--user=65532:65532',
    '--no-healthcheck', '--log-driver=none', '--stop-timeout=1',
    '--tmpfs=/workspace:' + writable, '--tmpfs=/fixture-scratch:' + writable,
    image,
  ];
}

function launch(args: readonly string[], endpoint?: string): ChildProcessWithoutNullStreams {
  return spawn('docker', endpoint ? ['--host=' + endpoint, ...args] : args, {
    shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    ...(endpoint ? { env: { ...process.env, DOCKER_HOST: undefined, DOCKER_CONTEXT: undefined } } : {}),
  });
}

function command(args: string[], endpoint?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = launch(args, endpoint);
    let out = '';
    let err = '';
    let bytes = 0;
    let exceeded = false;
    function stop() {
      exceeded = true;
      child.kill();
    }
    const timer = setTimeout(stop, 8_000);
    child.stdin.on('error', () => { /* The command does not need stdin. */ });
    child.stdin.end();
    const collect = (data: Buffer, stream: 'out' | 'err') => {
      bytes += data.length;
      if (bytes > 64 * 1024) { stop(); return; }
      if (stream === 'out') out += data.toString('utf8');
      else err += data.toString('utf8');
    };
    child.stdout.on('data', (data: Buffer) => collect(data, 'out'));
    child.stderr.on('data', (data: Buffer) => collect(data, 'err'));
    child.once('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(error.code === 'ENOENT' ? new DockerAbsent('Docker CLI is not installed.') : new DockerFailure(''));
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (exceeded || code !== 0) reject(new DockerFailure(exceeded ? '' : err));
      else resolve(out.trim());
    });
  });
}

export async function requireLocalDocker(): Promise<string> {
  const endpoint = process.env.DOCKER_HOST?.trim() ||
    await command(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  if (!localEndpoint.test(endpoint)) throw new Error('A local Docker socket or named pipe is required.');
  try {
    await command(['info', '--format', '{{.ServerVersion}}'], endpoint);
  } catch (error) {
    if (error instanceof DockerFailure &&
        !/permission denied|access is denied/i.test(error.diagnostic) &&
        /cannot connect to the Docker daemon|connection refused|system cannot find the file specified|no such file or directory/i.test(error.diagnostic)) {
      throw new DockerAbsent('Local Docker daemon is unavailable.');
    }
    throw error;
  }
  return endpoint;
}

export async function inspectImage(endpoint: string, image: string): Promise<void> {
  if (!immutableImage.test(image)) throw new Error('Provide a reviewed local image ID (sha256:…).');
  const volumes: unknown = JSON.parse(await command(
    ['image', 'inspect', '--format', '{{json .Config.Volumes}}', image], endpoint,
  ));
  if (volumes !== null && (typeof volumes !== 'object' || Array.isArray(volumes) || Object.keys(volumes).length !== 0)) {
    throw new Error('Target image declares volumes.');
  }
}

export async function createContainer(endpoint: string, image: string, name: string): Promise<string> {
  const id = await command(createArgs(image, name), endpoint);
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Docker returned an invalid container ID.');
  return id;
}

export function attachContainer(endpoint: string, id: string): ChildProcessWithoutNullStreams {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid container ID.');
  return launch(['start', '--attach', '--interactive', id], endpoint);
}

export async function removeContainer(endpoint: string, name: string): Promise<boolean> {
  if (!containerName.test(name)) throw new Error('Invalid runner name.');
  try {
    await command(['rm', '--force', name], endpoint);
    return true;
  } catch (error) {
    return error instanceof DockerFailure && /no such container/i.test(error.diagnostic);
  }
}
