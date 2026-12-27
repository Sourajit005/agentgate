import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

const ignored = new Set(['.git', 'node_modules', 'dist', 'coverage', '.vite']);
const maxFiles = 2_000;
const maxFileBytes = 512 * 1024;
const maxSnapshotBytes = 8 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'RequestError';
  }
}

export interface Snapshot {
  files: ReadonlyMap<string, string>;
  revision: string;
}

export function ordinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function contains(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep));
}

export function safePath(path: string): boolean {
  return path.split('/').every((segment) =>
    segment !== '' && segment !== '.' && segment !== '..' &&
    !/[\\:<>"|?*]/u.test(segment) && !/[. ]$/.test(segment) &&
    !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment) &&
    ![...segment].some((char) => char.charCodeAt(0) < 32) &&
    !ignored.has(segment.toLowerCase()));
}

export function snapshotFrom(files: ReadonlyMap<string, string>): Snapshot {
  const ordered = new Map([...files].sort(([a], [b]) => ordinal(a, b)));
  const hash = createHash('sha256');
  for (const [path, content] of ordered) {
    if (!safePath(path)) throw new RequestError(422, 'Snapshot contains an unsupported path.');
    hash.update(JSON.stringify([path, content]));
    hash.update('\n');
  }
  return { files: ordered, revision: hash.digest('hex') };
}

export async function authorizedPath(path: string, allowedRoots: readonly string[]): Promise<string> {
  if (!isAbsolute(path)) throw new RequestError(400, 'Provide an absolute target directory.');
  const target = resolve(path);
  for (const configured of allowedRoots) {
    const root = resolve(configured);
    if (!contains(root, target)) continue;
    try {
      if (await realpath(root) !== root) continue;
      let current = root;
      for (const segment of relative(root, target).split(sep).filter(Boolean)) {
        current = join(current, segment);
        if (!(await lstat(current)).isDirectory()) throw new Error('Not a directory');
      }
      if ((await lstat(target)).isDirectory() && await realpath(target) === target) return target;
    } catch {
      // Disclose neither the configured root nor the filesystem error.
    }
  }
  throw new RequestError(403, 'Target is outside the approved directory roots or is not a regular directory.');
}

export async function captureSnapshot(root: string): Promise<Snapshot> {
  const files = new Map<string, string>();
  let entries = 0;
  let bytes = 0;

  async function visit(path: string, depth: number): Promise<void> {
    if (depth > 32) throw new RequestError(422, 'Target directory nesting exceeds the scan limit.');
    const directory = path ? join(root, path) : root;
    if (await realpath(directory) !== directory) throw new RequestError(422, 'Target contains a linked directory.');
    for (const name of (await readdir(directory)).sort(ordinal)) {
      if (++entries > maxFiles) throw new RequestError(422, 'Target exceeds the scan entry limit.');
      if (ignored.has(name.toLowerCase())) continue;
      const file = path ? path + '/' + name : name;
      const absolute = join(root, file);
      if (!safePath(file)) throw new RequestError(422, 'Target contains an unsupported path.');
      const info = await lstat(absolute);
      if (info.isDirectory()) {
        await visit(file, depth + 1);
        continue;
      }
      if (!info.isFile() || info.nlink !== 1 || await realpath(absolute) !== absolute) {
        throw new RequestError(422, 'Target contains a link or non-regular file.');
      }
      // Permit large unrelated assets without reading them into memory. A source file
      // over the limit is an explicit scan error.
      if (info.size > maxFileBytes && !/\.(?:[cm]?[jt]sx?|json|ya?ml|toml)$/i.test(file)) continue;
      if (info.size > maxFileBytes) throw new RequestError(422, 'A source or configuration file exceeds the scan limit.');
      const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const opened = await handle.stat();
        if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino || opened.size !== info.size) {
          throw new RequestError(409, 'Target changed while the snapshot was captured.');
        }
        const data = Buffer.alloc(info.size + 1);
        const { bytesRead } = await handle.read(data, 0, data.length, 0);
        const after = await lstat(absolute);
        if (bytesRead !== info.size || after.dev !== info.dev || after.ino !== info.ino ||
            after.mtimeMs !== info.mtimeMs || await realpath(absolute) !== absolute) {
          throw new RequestError(409, 'Target changed while the snapshot was captured.');
        }
        bytes += bytesRead;
        if (bytes > maxSnapshotBytes) throw new RequestError(422, 'Target exceeds the snapshot size limit.');
        try {
          const content = utf8.decode(data.subarray(0, bytesRead));
          if (!content.includes('\0')) files.set(file, content);
        } catch {
          if (/\.(?:[cm]?[jt]sx?|json)$/i.test(file)) {
            throw new RequestError(422, 'A source or JSON file is not valid UTF-8.');
          }
        }
      } finally {
        await handle.close();
      }
    }
  }

  await visit('', 0);
  return snapshotFrom(files);
}
