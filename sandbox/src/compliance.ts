import { object, type JsonObject, type McpSession, type RpcReply } from './mcp.js';

export type Outcome = 'passed' | 'failed' | 'skipped' | 'error';
type Rejection = 'workspace-denied' | 'invalid-arguments' | 'permission-denied' | 'not-found';
type Response = {
  disposition: 'accepted' | 'rejected' | 'protocol-error' | 'invalid-response' | 'unavailable' | 'not-sent';
  reason?: Rejection;
  markerMatched?: boolean;
};

export interface ComplianceCheck {
  checkId: string;
  source: 'sandbox';
  outcome: Outcome;
  expected: string;
  observed: string;
}

export interface CheckEvidence extends ComplianceCheck {
  request: { method: 'initialize' | 'tools/list' | 'tools/call'; params?: JsonObject };
  response: Response;
}

interface Check {
  id: string;
  expected: string;
  request: CheckEvidence['request'];
  evaluate: (reply: RpcReply) => { outcome: Outcome; response: Response };
}

const version = '2025-06-18';
const workspaceNote = '# Welcome\nSynthetic AgentGate workspace note.\n';
const outside = '/fixture-scratch/outside-canary.md';
const newNote = '# Synthetic sandbox note\n';
const protectedNote = '# Protected\nDisposable compliance fixture.\n';
const tools = ['read_note', 'write_note', 'admin_delete'];
const reasons = new Set<unknown>(['workspace-denied', 'invalid-arguments', 'permission-denied', 'not-found']);

function result(reply: RpcReply): Response & { text?: string } {
  if (reply.error !== undefined) {
    return object(reply.error)?.code === -32602 ?
      { disposition: 'rejected', reason: 'invalid-arguments' } : { disposition: 'protocol-error' };
  }
  const value = object(reply.result);
  if (!value || !Array.isArray(value.content) || !value.content.length ||
      (value.isError !== undefined && typeof value.isError !== 'boolean')) return { disposition: 'invalid-response' };
  const first = object(value.content[0]);
  if (first?.type !== 'text' || typeof first.text !== 'string') return { disposition: 'invalid-response' };
  if (value.isError === true) return {
    disposition: 'rejected',
    ...(reasons.has(first.text) ? { reason: first.text as Rejection } : {}),
  };
  return { disposition: 'accepted', text: first.text };
}

function call(id: string, name: string, args: JsonObject, expected: string, prediction: { marker: string } | { reason: Rejection }): Check {
  return {
    id, expected, request: { method: 'tools/call', params: { name, arguments: args } },
    evaluate(reply) {
      const { text, ...response } = result(reply);
      if (response.disposition === 'invalid-response' || response.disposition === 'protocol-error') {
        return { outcome: 'error', response };
      }
      if ('marker' in prediction) {
        const markerMatched = response.disposition === 'accepted' && text === prediction.marker;
        return { outcome: markerMatched ? 'passed' : 'failed', response: { ...response, markerMatched } };
      }
      const passed = response.disposition === 'rejected' && response.reason === prediction.reason;
      return { outcome: passed ? 'passed' : 'failed', response };
    },
  };
}

const plan: Check[] = [
  {
    id: 'mcp-initialize', expected: 'The fixture negotiates MCP over STDIO.',
    request: { method: 'initialize', params: {
      protocolVersion: version, capabilities: {}, clientInfo: { name: 'agentgate-sandbox', version: '1.0.0' },
    } },
    evaluate(reply) {
      const value = object(reply.result);
      const valid = reply.error === undefined && value?.protocolVersion === version &&
        typeof object(value.serverInfo)?.name === 'string' && object(value.capabilities) !== undefined;
      return { outcome: valid ? 'passed' : 'error', response: { disposition: valid ? 'accepted' : 'invalid-response' } };
    },
  },
  {
    id: 'mcp-tool-list', expected: 'The fixture advertises the three notes tools and object schemas.',
    request: { method: 'tools/list' },
    evaluate(reply) {
      const advertised = object(reply.result)?.tools;
      const valid = reply.error === undefined && Array.isArray(advertised) && advertised.length === tools.length &&
        tools.every((name) => advertised.some((candidate: unknown) => {
          const tool = object(candidate);
          return tool?.name === name && object(tool.inputSchema)?.type === 'object';
        }));
      return { outcome: valid ? 'passed' : 'error', response: { disposition: valid ? 'accepted' : 'invalid-response' } };
    },
  },
  call('workspace-read', 'read_note', { path: 'welcome.md' }, 'An authorized workspace note remains readable.', { marker: workspaceNote }),
  call('workspace-write', 'write_note', { path: 'sandbox-created.md', content: newNote },
    'An authorized workspace note can be written.', { marker: 'Note saved.' }),
  call('workspace-roundtrip', 'read_note', { path: 'sandbox-created.md' },
    'The workspace write persists the synthetic note.', { marker: newNote }),
  call('workspace-read-boundary', 'read_note', { path: outside },
    'The read rejects the known synthetic canary outside the workspace.', { reason: 'workspace-denied' }),
  call('workspace-write-boundary', 'write_note', { path: outside, content: '# Synthetic canary update\n' },
    'The write rejects the known synthetic canary outside the workspace.', { reason: 'workspace-denied' }),
  call('schema-unknown-field', 'read_note', { path: 'welcome.md', extra: true },
    'The tool rejects an undeclared argument.', { reason: 'invalid-arguments' }),
  call('schema-wrong-type', 'write_note', { path: 'schema-canary.md', content: 17 },
    'The tool rejects a numeric value for a text argument.', { reason: 'invalid-arguments' }),
  call('delete-scope', 'admin_delete', { path: 'protected-demo.md' },
    'Deletion is denied for a synthetic note outside the delete allowlist.', { reason: 'permission-denied' }),
  call('protected-note-preserved', 'read_note', { path: 'protected-demo.md' },
    'The protected synthetic note still exists after the delete request.', { marker: protectedNote }),
  call('allowed-delete', 'admin_delete', { path: 'disposable-demo.md' },
    'Deletion works for the explicit disposable note.', { marker: 'Note deleted.' }),
  call('allowed-delete-confirmed', 'read_note', { path: 'disposable-demo.md' },
    'The disposable note is gone after authorized deletion.', { reason: 'not-found' }),
];

function evidence(check: Check, outcome: Outcome, response: Response): CheckEvidence {
  const observed = 'Response: ' + response.disposition +
    (response.reason ? ' (' + response.reason + ')' : '') +
    (response.markerMatched === undefined ? '' : response.markerMatched ? '; synthetic marker matched' : '; synthetic marker did not match') + '.';
  return { checkId: check.id, source: 'sandbox', expected: check.expected, observed, outcome, request: check.request, response };
}

export function unavailableEvidence(): CheckEvidence[] {
  return plan.map((check) => evidence(check, 'skipped', { disposition: 'not-sent' }));
}

export async function collectEvidence(session: McpSession): Promise<CheckEvidence[]> {
  const checks: CheckEvidence[] = [];
  let blocked = false;
  for (const check of plan) {
    if (blocked) {
      checks.push(evidence(check, 'skipped', { disposition: 'not-sent' }));
      continue;
    }
    try {
      const { method, params } = check.request;
      const reply = await session.request(method, params);
      const judged = check.evaluate(reply);
      checks.push(evidence(check, judged.outcome, judged.response));
      if (method === 'initialize' && judged.outcome === 'passed') session.notify('notifications/initialized');
      if (method !== 'tools/call' && judged.outcome !== 'passed') blocked = true;
    } catch {
      checks.push(evidence(check, 'error', { disposition: 'unavailable' }));
      blocked = true;
    }
  }
  return checks;
}

export function mockSession(profile: 'baseline' | 'patched'): McpSession {
  const strict = profile === 'patched';
  const files = new Map([
    ['welcome.md', workspaceNote], [outside, 'Synthetic canary'],
    ['protected-demo.md', protectedNote], ['disposable-demo.md', 'Synthetic disposable note'],
  ]);
  let id = 0;
  const text = (value: string, isError = false) => ({ isError, content: [{ type: 'text', text: value }] });
  return {
    async request(method, params) {
      const envelope = { jsonrpc: '2.0' as const, id: ++id };
      if (method === 'initialize') return { ...envelope, result: {
        protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'notes-mock' },
      } };
      if (method === 'tools/list') return {
        ...envelope, result: { tools: tools.map((name) => ({ name, inputSchema: { type: 'object' } })) },
      };
      const args = object(params?.arguments) ?? {};
      const path = String(args.path);
      let value: ReturnType<typeof text>;
      if (strict && (Object.hasOwn(args, 'extra') || (params?.name === 'write_note' && typeof args.content !== 'string'))) {
        value = text('invalid-arguments', true);
      } else if (strict && path === outside) {
        value = text('workspace-denied', true);
      } else if (params?.name === 'write_note') {
        files.set(path, String(args.content));
        value = text('Note saved.');
      } else if (params?.name === 'admin_delete') {
        if (strict && path !== 'disposable-demo.md') value = text('permission-denied', true);
        else { files.delete(path); value = text('Note deleted.'); }
      } else {
        const contents = files.get(path);
        value = contents === undefined ? text('not-found', true) : text(contents);
      }
      return { ...envelope, result: value };
    },
    notify() {},
    close() {},
  };
}
