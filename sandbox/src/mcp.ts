import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

export type JsonObject = Record<string, unknown>;
export interface RpcReply {
  jsonrpc: '2.0';
  id: number;
  result?: unknown;
  error?: unknown;
}

export interface McpSession {
  request(method: string, params?: JsonObject): Promise<RpcReply>;
  notify(method: string): void;
  close(): void;
}

export function object(value: unknown): JsonObject | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : undefined;
}

interface Pending {
  id: number;
  resolve: (value: RpcReply) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class StdioMcp implements McpSession {
  private readonly decode = new StringDecoder('utf8');
  private readonly deadline: ReturnType<typeof setTimeout>;
  private next = 0;
  private buffer = '';
  private bytes = 0;
  private pending: Pending | undefined;
  private stopped = false;

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    this.deadline = setTimeout(() => this.close(), 25_000);
    child.stdout.on('data', (chunk: Buffer) => {
      if (!this.count(chunk)) return;
      this.buffer += this.decode.write(chunk);
      let end = this.buffer.indexOf('\n');
      while (!this.stopped && end !== -1) {
        const line = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 1);
        this.receive(line);
        end = this.buffer.indexOf('\n');
      }
    });
    child.stderr.on('data', (chunk: Buffer) => { this.count(chunk); });
    child.stdin.on('error', () => this.close());
    child.once('error', () => this.close());
    child.once('close', () => this.close());
  }

  private count(chunk: Buffer): boolean {
    this.bytes += chunk.length;
    if (this.bytes > 128 * 1024) this.close();
    return !this.stopped;
  }

  private receive(line: string): void {
    let message: JsonObject | undefined;
    try {
      message = object(JSON.parse(line) as unknown);
    } catch {
      this.close();
      return;
    }
    if (message?.jsonrpc !== '2.0') { this.close(); return; }
    const pending = this.pending;
    if (!pending || message.id !== pending.id) return;
    const result = Object.hasOwn(message, 'result');
    const error = Object.hasOwn(message, 'error');
    if (result === error) { this.close(); return; }
    clearTimeout(pending.timer);
    this.pending = undefined;
    pending.resolve({ jsonrpc: '2.0', id: pending.id, ...(result ? { result: message.result } : { error: message.error }) });
  }

  request(method: string, params?: JsonObject): Promise<RpcReply> {
    if (this.stopped || this.pending) return Promise.reject(new Error('MCP transport is unavailable.'));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      // Docker Desktop can take longer to attach the first STDIO stream.
      // Later calls keep their short bound; the total session deadline still applies.
      const timeout = method === 'initialize' ? 10_000 : 4_000;
      this.pending = { id, resolve, reject, timer: setTimeout(() => this.close(), timeout) };
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string): void {
    this.write({ jsonrpc: '2.0', method });
  }

  private write(value: JsonObject): void {
    if (!this.stopped) this.child.stdin.write(JSON.stringify(value) + '\n');
  }

  close(): void {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.deadline);
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(new Error('MCP transport ended before a valid response.'));
      this.pending = undefined;
    }
    this.child.stdin.destroy();
    this.child.kill();
  }
}
