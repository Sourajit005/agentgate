import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, copyFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import { consoleApi } from '../server/console.mjs';

const handler = consoleApi(fileURLToPath(new URL('../../', import.meta.url)));
const server = createServer((req, res) =>
  handler(req, res, () => res.writeHead(404).end()),
).listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const send = async (route, body, event) => {
    const res = await globalThis.fetch(
      'http://127.0.0.1:' + server.address().port + '/api/console/' + route,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    );
    const frames = (await res.text()).split('\n\n');
    const result = frames.find((frame) =>
      frame.startsWith('event: ' + event + '\n'),
    );
    assert.ok(
      result,
      frames.find((frame) => frame.startsWith('event: error')) ||
        'No terminal event',
    );
    return JSON.parse(result.slice(result.indexOf('data: ') + 6));
  };
  const { report, checks } = await send('scan', { kind: 'demo' }, 'report');
  assert.equal(report.sandbox.status, 'completed', report.sandbox.summary);
  const failed = checks.filter((c) => c.outcome === 'failed').length;
  assert.ok(failed > 0);
  const after = await send(
    'patch',
    { auditId: report.auditId, findingId: report.findings[0].id },
    'patch',
  );
  assert.equal(after.verified, true, JSON.stringify(after.patch.verification));
  assert.ok(after.checks.every((c) => c.outcome === 'passed'));
  const temp = await mkdtemp(join(tmpdir(), 'agentgate-patch-check-'));
  try {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const runtime = existsSync(join(root, 'demo-fixtures/notes-mcp/policy.mts'))
      ? root
      : join(root, 'frontend/node_modules/.agentgate-runtime');
    for (const name of ['policy.mts', 'config.mts'])
      await copyFile(
        join(runtime, 'demo-fixtures/notes-mcp', name),
        join(temp, name),
      );
    await writeFile(join(temp, 'audit.patch'), after.patch.unifiedDiff);
    execFileSync('git', ['apply', '--check', 'audit.patch'], { cwd: temp });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  process.stdout.write(
    failed +
      ' baseline failures; ' +
      after.checks.length +
      ' patched checks passed; regression failed before and passed after.\n',
  );
} finally {
  server.close();
}
