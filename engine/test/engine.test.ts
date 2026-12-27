import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, test, vi } from 'vitest';
import { analyze } from '../src/analyzer/index.js';
import type { AuditReport, PatchResult } from '../src/contracts.js';
import { applyInIsolatedCopy, proposePatch } from '../src/patcher/index.js';
import { createSandboxRunner, dockerArgs, type SandboxRunner } from '../src/sandbox-runner.js';
import { createApp } from '../src/server.js';
import { authorizedPath, captureSnapshot, snapshotFrom, type Snapshot } from '../src/snapshot.js';

const directories: string[] = [];
const git = promisify(execFile);
const demo = new URL('../../demo-fixtures/notes-mcp/', import.meta.url);

async function temporary() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'agentgate-test-')));
  directories.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function sample(file: string, content: string) {
  return snapshotFrom(new Map([[file, content]]));
}

test('snapshot paths are portable and cannot alias Windows devices or dot directories', () => {
  for (const path of ['aux.txt', 'src/COM1', 'src/.. /notes.md', 'src/item.', 'D:\\notes.md', 'src/item:stream']) {
    expect(() => sample(path, 'test')).toThrow();
  }
  expect(sample('src/notes.ts', 'export {};').files.has('src/notes.ts')).toBe(true);
});

function finding(snapshot: Snapshot, rule: string, path?: string) {
  const hit = analyze(snapshot).hits.find(({ finding }) => finding.ruleId === rule && (!path || finding.location.file === path));
  if (!hit) throw new Error('Expected a test finding for ' + rule);
  return hit.finding;
}

test('fixture finds the five categories in stable order with precise source anchors', async () => {
  const paths = ['mcp.json', 'config.mts', 'policy.mts', 'server.mjs', 'server.mts'];
  const data = await Promise.all(paths.map(async (path) => [path, await readFile(new URL(path, demo), 'utf8')] as const));
  const normal = analyze(snapshotFrom(new Map(data))).hits.map(({ finding }) => finding);
  const reversed = analyze(snapshotFrom(new Map(data.reverse()))).hits.map(({ finding }) => finding);
  expect(normal).toEqual(reversed);
  expect(new Set(normal.map(({ ruleId }) => ruleId))).toEqual(new Set([
    'filesystem-allowlist', 'tool-input-schema', 'hardcoded-credential', 'tool-capabilities', 'untrusted-output',
  ]));
  expect(normal.find(({ ruleId }) => ruleId === 'hardcoded-credential')).toMatchObject({
    owaspAgenticId: 'ASI03', location: { file: 'config.mts', line: 2, column: 27 },
  });
  expect(JSON.stringify(normal)).not.toContain('DEMO_API_KEY_12345');
});

test('parses imported JS APIs and bounds Zod object schemas without importing the target', () => {
  const source = [
    "import { readFile as read } from 'node:fs/promises';",
    "import { z } from 'zod';",
    "server.registerTool('read', { inputSchema: { name: z.string().optional() } }, async ({ name }) => read(name));",
    "throw new Error('Auditing must not evaluate this file');",
  ].join('\n');
  const snapshot = sample('src/server.ts', source);
  const read = finding(snapshot, 'filesystem-allowlist');
  expect(read.location).toMatchObject({ file: 'src/server.ts', line: 3 });
  const fix = proposePatch(snapshot, finding(snapshot, 'tool-input-schema'), 'audit-1');
  expect(fix.after.files.get('src/server.ts')).toContain('z.object({ name: z.string().max(4096).optional() }).strict()');
  expect(analyze(fix.after).hits.map(({ finding }) => finding.ruleId)).toEqual(['filesystem-allowlist']);
});

test('source fixes add the appropriate runtime guard and a git-applicable diff including the permanent test', async () => {
  const source = "import { readFileSync } from 'node:fs';\nexport const readNote = (name: string) => readFileSync(name, 'utf8');\n";
  const path = 'src/notes.ts';
  const snapshot = sample(path, source);
  const fix = proposePatch(snapshot, finding(snapshot, 'filesystem-allowlist'), 'audit-2');
  expect(fix.beforeWithTest.files.get(path)).toBe(source);
  expect(fix.after.files.get(path)).toContain('agentgateApprovedReadPath(name)');
  expect(fix.result.regressionTestFile.content).toContain("vi.stubEnv('AGENTGATE_ALLOWED_READ_ROOT'");
  expect(fix.result.unifiedDiff).toContain('diff --git a/' + fix.result.regressionTestFile.path);
  expect(analyze(fix.after).hits).toEqual([]);
  expect(await applyInIsolatedCopy(snapshot, fix)).toEqual(fix.after);

  const dir = await temporary();
  await mkdir(join(dir, 'src'));
  await writeFile(join(dir, path), source);
  await writeFile(join(dir, 'fix.patch'), fix.result.unifiedDiff);
  await git('git', ['init', '--quiet'], { cwd: dir });
  await git('git', ['config', 'core.autocrlf', 'false'], { cwd: dir });
  await git('git', ['apply', '--unidiff-zero', '--check', 'fix.patch'], { cwd: dir });
  await git('git', ['apply', '--unidiff-zero', 'fix.patch'], { cwd: dir });
  for (const path of fix.touchedFiles) {
    expect(await readFile(join(dir, path), 'utf8')).toBe(fix.after.files.get(path));
  }
});

test('source write and dynamic response fixes enforce deny and text boundaries', () => {
  const snapshot = sample('server.mjs', [
    "import { writeFile } from 'node:fs/promises';",
    'export async function save(name, message) {',
    '  await writeFile(name, message);',
    "  return { content: [{ type: 'text', text: message }] };",
    '}',
  ].join('\n'));
  const writes = proposePatch(snapshot, finding(snapshot, 'tool-capabilities'), 'audit-3');
  expect(writes.after.files.get('server.mjs')).toContain('writeFile(agentgateDenyCapability(), message)');
  const response = proposePatch(writes.after, finding(writes.after, 'untrusted-output'), 'audit-4');
  expect(response.after.files.get('server.mjs')).toContain('text: agentgateUntrustedText(message)');
  expect(analyze(response.after).hits).toEqual([]);
});

test('secret remediation requires a specific environment variable and redacts the API diff', () => {
  const secret = 'synthetic-value-which-must-not-appear';
  const snapshot = sample('server.mjs', 'export const apiKey = ' + JSON.stringify(secret) + ';\n');
  const proposal = proposePatch(snapshot, finding(snapshot, 'hardcoded-credential'), 'audit-5');
  expect(proposal.result.unifiedDiff).toContain('[REDACTED]');
  expect(JSON.stringify(proposal.result)).not.toContain(secret);
  expect(proposal.after.files.get('server.mjs')).toContain('agentgateRequiredEnv("AGENTGATE_API_KEY")');
  expect(proposal.redacted).toBe(true);
});

test('manifest fixes narrow each explicit policy and unsupported configuration is left to manual review', () => {
  let snapshot = sample('mcp.json', JSON.stringify({ tools: [{
    name: 'notes', capabilities: { read: true, shell: true }, inputSchema: {
      type: 'object', properties: { name: { type: 'string' } }, required: ['name'],
    },
  }] }, null, 2) + '\n');
  for (const rule of ['filesystem-allowlist', 'tool-capabilities', 'tool-input-schema', 'untrusted-output']) {
    snapshot = proposePatch(snapshot, finding(snapshot, rule), 'audit-6').after;
  }
  expect(analyze(snapshot).hits).toEqual([]);
  expect(snapshot.files.get('mcp.json')).toContain('"required":["name"]');
  const unsupported = sample('tool.schema.json', '{"type":"object","$ref":"other.json"}');
  expect(() => proposePatch(unsupported, finding(unsupported, 'tool-input-schema'), 'audit-6')).toThrow('manual fix');
});

test('host source capture refuses linked paths without reading their targets', async () => {
  const root = await temporary();
  const outside = await temporary();
  await writeFile(join(outside, 'source.mjs'), 'export {};\n');
  try {
    await symlink(outside, join(root, 'linked'), 'junction');
  } catch (error) {
    if (process.platform !== 'win32' || !(error instanceof Error) || !('code' in error) || error.code !== 'EPERM') throw error;
    // Windows app containers may forbid junction creation. The approved-root
    // boundary can still be exercised without a link.
    await expect(authorizedPath(outside, [root])).rejects.toThrow('approved directory');
    return;
  }
  await expect(authorizedPath(join(root, 'linked'), [root])).rejects.toThrow('approved directory');
  await expect(captureSnapshot(root)).rejects.toThrow('link');
});

test('Docker adapter requires a configured image and uses a locked-down invocation', async () => {
  const runtime = createSandboxRunner(undefined);
  const snapshot = sample('server.mjs', 'export {};\n');
  expect((await runtime.scan(snapshot)).status).toBe('not-run');
  expect((await runtime.verify(snapshot, 'test.mjs')).status).toBe('not-run');
  const args = dockerArgs('sha256:' + 'a'.repeat(64), 'agentgate-test');
  expect(args).toEqual(expect.arrayContaining([
    '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--user=65532:65532', '--memory=256m', '--memory-swap=256m', '--cpus=0.5', '--pids-limit=64',
  ]));
  expect(args.some((arg) => /^(?:--privileged|--mount|--volume|--publish)/.test(arg))).toBe(false);
});

function reportFrom(text: string): AuditReport {
  const event = text.split('\n\n').find((part) => part.startsWith('event: report\n'));
  if (!event) throw new Error('No report in SSE response: ' + text);
  return JSON.parse(event.slice('event: report\ndata: '.length)) as AuditReport;
}

test('REST demo and SSE scan work without login, and remediation verifies both copies without mutating input', async () => {
  const root = await temporary();
  const file = join(root, 'mcp.json');
  const original = '{"tools":[{"name":"notes","inputSchema":{"type":"object","properties":{}}}]}';
  await writeFile(file, original);
  const scan = vi.fn<SandboxRunner['scan']>(async () => ({
    status: 'completed', summary: 'Synthetic test runner.', complianceTranscript: [],
  }));
  const verify = vi.fn<SandboxRunner['verify']>(async (snapshot, testFile) => {
    const fixed = snapshot.files.get('mcp.json')?.includes('"additionalProperties":false') ?? false;
    expect(snapshot.files.get(testFile)).toBeDefined();
    const status = fixed ? 'passed' : 'failed';
    return {
      status, summary: 'Synthetic verdict.',
      complianceTranscript: [{ checkId: 'boundary-regression', source: 'sandbox', outcome: status, expected: 'Schema is closed.', observed: status }],
    };
  });
  const app = createApp({ allowedRoots: [root], demoDirectory: root, sandbox: { scan, verify } });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No HTTP port');
    const url = 'http://127.0.0.1:' + address.port;
    const post = (route: string, data: unknown) => fetch(url + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    const preset = await fetch(url + '/api/demo/preset');
    expect(await preset.json()).toMatchObject({ id: 'notes-mcp', requiresLogin: false });
    const response = await post('/api/scan', { preset: 'notes-mcp' });
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const events = await response.text();
    expect(events).toContain('event: progress\ndata: {"stage":"sandbox"');
    const report = reportFrom(events);
    expect(report.sandbox.status).toBe('completed');
    expect(scan).toHaveBeenCalledOnce();
    const local = await post('/api/scan', { path: root });
    expect(reportFrom(await local.text()).target.sourceRevision).toBe(report.target.sourceRevision);
    const findingId = report.findings.find((item) => item.ruleId === 'tool-input-schema')?.id;
    const body = { auditId: report.auditId, findingId };
    const remediate = await post('/api/remediate', body);
    expect(remediate.status).toBe(200);
    const result = await remediate.json() as { patch: PatchResult; bundle: { remediationVerified: boolean; patchFile: { applyable: boolean } } };
    expect(result.patch.verification.before.status).toBe('failed');
    expect(result.patch.verification.after.status).toBe('passed');
    expect(result.bundle).toMatchObject({ remediationVerified: true, patchFile: { applyable: true } });
    expect(verify).toHaveBeenCalledTimes(2);
    expect(await readFile(file, 'utf8')).toBe(original);
    await writeFile(file, original + '\n');
    expect((await post('/api/remediate', body)).status).toBe(409);
    expect((await post('/api/scan', { path: tmpdir() })).status).toBe(403);
    expect((await post('/api/scan', { url: 'https://example.invalid/target' })).status).toBe(400);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
