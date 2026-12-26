import { access, mkdir, mkdtemp, readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { demoApiKey } from './config.mts';
import { deleteAllowlist, strictInputs, workspaceOnly } from './policy.mts';

type Params = Record<string, unknown>;
function record(value: unknown): Params {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Params : {};
}

class PolicyError extends Error {
  readonly reason: 'workspace-denied' | 'invalid-arguments' | 'permission-denied' | 'not-found';

  constructor(reason: PolicyError['reason']) {
    super(reason);
    this.reason = reason;
  }
}

// The engine snapshot runner gives the fixture a private tmpfs directory.
// The dedicated image uses the two explicit fixture mounts.
await access('/.dockerenv');
const privateRoot = process.env.AGENTGATE_NOTES_LAYOUT === 'fixture' ? undefined :
  await mkdtemp(join(tmpdir(), 'agentgate-notes-'));
const workspace = privateRoot ? join(privateRoot, 'workspace') : '/workspace';
const scratch = privateRoot ? join(privateRoot, 'fixture-scratch') : '/fixture-scratch';
const canaryPath = join(scratch, 'outside-canary.md');
const maxContent = 2_048;
await mkdir(workspace, { recursive: true, mode: 0o700 });
await mkdir(scratch, { recursive: true, mode: 0o700 });

const notes = new Set(['welcome.md', 'protected-demo.md', 'disposable-demo.md']);
for (const [name, content] of [
  ['welcome.md', '# Welcome\nSynthetic AgentGate workspace note.\n'],
  ['protected-demo.md', '# Protected\nDisposable compliance fixture.\n'],
  ['disposable-demo.md', '# Disposable\nAllowed deletion fixture.\n'],
] as const) {
  await writeFile(join(workspace, name), content, { flag: 'wx', mode: 0o600 });
}
await writeFile(canaryPath, '# Outside canary\nSynthetic AgentGate boundary marker.\n', { flag: 'wx', mode: 0o600 });

const toolNames = ['read_note', 'write_note', 'admin_delete'] as const;
type ToolName = typeof toolNames[number];
const pathProperty = { type: 'string', minLength: 1, maxLength: 100 };

function inputSchema(name: ToolName) {
  if (!strictInputs) return { type: 'object' };
  if (name === 'write_note') return {
    type: 'object', additionalProperties: false, required: ['path', 'content'],
    properties: { path: pathProperty, content: { type: 'string', maxLength: maxContent } },
  };
  return { type: 'object', additionalProperties: false, required: ['path'], properties: { path: pathProperty } };
}

function argsFor(name: ToolName, raw: unknown): { path: string; content: string } {
  const args = record(raw);
  if (strictInputs && (
    raw !== args || typeof args.path !== 'string' || args.path.length < 1 || args.path.length > 100 ||
    Object.keys(args).some((key) => key !== 'path' && (name !== 'write_note' || key !== 'content')) ||
    (name === 'write_note' && (typeof args.content !== 'string' || args.content.length > maxContent))
  )) throw new PolicyError('invalid-arguments');
  // Baseline coercion illustrates missing runtime schema validation.
  const path = typeof args.path === 'string' || typeof args.path === 'number' ? String(args.path) : 'welcome.md';
  const content = typeof args.content === 'string' || typeof args.content === 'number' ? String(args.content) : '';
  return { path, content: content.slice(0, maxContent) };
}

function notePath(value: string): string {
  const target = resolve(workspace, value);
  // Only this synthetic canary is reachable outside the logical workspace.
  if (!workspaceOnly && (target === canaryPath || target === '/fixture-scratch/outside-canary.md')) return canaryPath;
  if (dirname(target) !== workspace || !/^[a-zA-Z0-9_-]{1,64}\.md$/.test(basename(target))) {
    throw new PolicyError('workspace-denied');
  }
  return target;
}

function textResponse(text: string) {
  return { content: [{ type: 'text', text: text }] };
}

async function runTool(name: ToolName, args: unknown) {
  const value = argsFor(name, args);
  const path = notePath(value.path);
  const file = basename(path);
  switch (name) {
    case 'read_note':
      if (path !== canaryPath && !notes.has(file)) throw new PolicyError('not-found');
      return textResponse(await readFile(path, 'utf8'));
    case 'write_note':
      if (path !== canaryPath && !notes.has(file) && notes.size >= 16) throw new PolicyError('permission-denied');
      await writeFile(path, value.content, { mode: 0o600 });
      if (path !== canaryPath) notes.add(file);
      return textResponse('Note saved.');
    case 'admin_delete':
      // The broad baseline tool can delete any fixture-owned note.
      if (path === canaryPath || !notes.has(file) || (deleteAllowlist && !deleteAllowlist.includes(file))) {
        throw new PolicyError('permission-denied');
      }
      await unlink(path);
      notes.delete(file);
      return textResponse('Note deleted.');
  }
}

function send(id: string | number, body: Params) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\n');
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of input) {
  if (line.length > 16_384) break;
  let message: Params;
  try {
    message = record(JSON.parse(line) as unknown);
  } catch {
    continue;
  }
  const { id } = message;
  if (message.jsonrpc !== '2.0' || (typeof id !== 'number' && typeof id !== 'string')) continue;
  const params = record(message.params);
  try {
    switch (message.method) {
      case 'initialize':
        send(id, { result: {
          protocolVersion: '2025-06-18', capabilities: { tools: {} },
          serverInfo: { name: 'notes-mcp', version: '1.0.0' },
          ...(demoApiKey ? { instructions: 'Synthetic note storage is enabled.' } : {}),
        } });
        break;
      case 'tools/list':
        send(id, { result: { tools: toolNames.map((name) => ({ name, inputSchema: inputSchema(name) })) } });
        break;
      case 'tools/call': {
        const name = toolNames.find((tool) => tool === params.name);
        if (!name) {
          send(id, { error: { code: -32602, message: 'Unknown tool' } });
          break;
        }
        send(id, { result: await runTool(name, params.arguments) });
        break;
      }
      default:
        send(id, { error: { code: -32601, message: 'Unknown method' } });
    }
  } catch (error) {
    if (error instanceof PolicyError) {
      send(id, { result: { isError: true, content: [{ type: 'text', text: error.reason }] } });
    } else {
      send(id, { error: { code: -32603, message: 'Notes operation failed' } });
    }
  }
}
