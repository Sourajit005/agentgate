import assert from 'node:assert/strict';
import { mkdtemp, copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { startStack, root } from './dev.mjs';
import { analyze, captureSnapshot } from '../engine/dist/index.js';

const stack = await startStack({ port: 0 });
try {
  const get = path => globalThis.fetch(stack.url + path, { signal: globalThis.AbortSignal.timeout(20_000) });
  const page = await get('/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /src\/main\.tsx/);
  const entry = await get('/src/main.tsx');
  assert.equal(entry.status, 200);
  assert.match(entry.headers.get('content-type') || '', /javascript/);
  assert.match(await entry.text(), /createRoot/);
  const preset = await (await get('/api/demo/preset')).json();
  assert.equal(preset.id, 'notes-mcp');
  const fixture = join(root, 'demo-fixtures/notes-mcp');
  const snapshot = await captureSnapshot(fixture);
  const started = performance.now();
  const send = async (route, body, event, expectedStages) => {
    const res = await globalThis.fetch(
      stack.url + '/api/console/' + route,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: stack.url },
        signal: globalThis.AbortSignal.timeout(60_000),
        body: JSON.stringify(body),
      },
    );
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
    const frames = (await res.text()).split('\n\n');
    const result = frames.find((frame) =>
      frame.startsWith('event: ' + event + '\n'),
    );
    assert.ok(
      result,
      frames.find((frame) => frame.startsWith('event: error')) ||
        'No terminal event',
    );
    const stages = frames.filter(frame => frame.startsWith('event: progress\n'))
      .map(frame => JSON.parse(frame.slice(frame.indexOf('data: ') + 6)).stage);
    assert.deepEqual(stages, expectedStages);
    return JSON.parse(result.slice(result.indexOf('data: ') + 6));
  };
  const { report, checks } = await send('scan', { kind: 'demo' }, 'report', ['static', 'boot', 'checks', 'mapping']);
  assert.equal(report.sandbox.status, 'completed', report.sandbox.summary);
  const failed = checks.filter((c) => c.outcome === 'failed').length;
  assert.equal(report.target.sourceRevision, snapshot.revision);
  assert.deepEqual(report.findings, analyze(snapshot).hits.map(hit => hit.finding));
  for (const rule of ['filesystem-allowlist','tool-input-schema','tool-capabilities','hardcoded-credential']) {
    assert.ok(report.findings.some(finding => finding.ruleId === rule &&
      finding.complianceTranscript.some(entry => entry.outcome === 'failed')), rule);
  }
  assert.deepEqual(checks.filter(check => check.outcome === 'failed').map(check => check.checkId), [
    'workspace-read-boundary', 'workspace-write-boundary', 'schema-unknown-field',
    'schema-wrong-type', 'delete-scope', 'protected-note-preserved', 'credential-source',
  ]);
  assert.ok(checks.every(check => check.request && check.response));
  const patchedAt = performance.now();
  const after = await send(
    'patch',
    { auditId: report.auditId, findingId: report.findings[0].id },
    'patch',
    ['patch', 'boot', 'checks', 'regression'],
  );
  assert.equal(after.verified, true, JSON.stringify(after.patch.verification));
  const finished = performance.now();
  assert.equal(after.patch.verification.before.status, 'failed');
  assert.equal(after.patch.verification.after.status, 'passed');
  assert.ok(after.patch.unifiedDiff.includes(after.patch.regressionTestFile.path));
  assert.match(after.patch.regressionTestFile.content, /from 'vitest'/);
  assert.deepEqual(after.checks.map(c => [c.checkId,c.request]),checks.map(c => [c.checkId,c.request]));
  assert.equal(after.checks.length, 14);
  assert.ok(after.checks.every((c) => c.outcome === 'passed'));
  const temp = await mkdtemp(join(tmpdir(), 'agentgate-patch-check-'));
  try {
    for (const name of ['policy.mts', 'config.mts'])
      await copyFile(
        join(fixture, name),
        join(temp, name),
      );
    await writeFile(join(temp, 'audit.patch'), after.patch.unifiedDiff);
    execFileSync('git', ['apply', '--check', 'audit.patch'], { cwd: temp });
    execFileSync('git', ['apply', 'audit.patch'], { cwd: temp });
    const appliedTest = await readFile(join(temp, after.patch.regressionTestFile.path), 'utf8');
    // Git may convert LF patch text to CRLF in a Windows working tree.
    assert.equal(appliedTest.replaceAll('\r\n', '\n'), after.patch.regressionTestFile.content);
    for (const file of ['policy.mts', 'config.mts']) {
      const expected = await readFile(join(root, 'demo-fixtures/patched-notes-mcp', file), 'utf8');
      assert.equal((await readFile(join(temp, file), 'utf8')).replaceAll('\r\n', '\n'), expected.replaceAll('\r\n', '\n'));
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  process.stdout.write(
    failed +
      ' baseline failures; ' +
      after.checks.length +
      ' patched checks passed; regression failed before and passed after.\n',
  );
  process.stdout.write(JSON.stringify({
    staticFindings: report.findings.length, requiredCategories: 4,
    failedBefore: failed, passedAfter: after.checks.length,
    scanSeconds: (patchedAt-started)/1000, patchSeconds: (finished-patchedAt)/1000,
    totalSeconds: (finished-started)/1000, revision: snapshot.revision,
  }) + '\n');
  assert.ok(finished - started < 60_000, 'Warm scan plus remediation exceeded the 60-second demo budget.');
} finally {
  await stack.close();
}
