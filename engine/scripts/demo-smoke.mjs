import assert from 'node:assert/strict';
import { once } from 'node:events';
import process from 'node:process';
import { createApp, createSandboxRunner } from '../dist/index.js';

const image = process.env.AGENTGATE_DOCKER_RUNNER_IMAGE;
assert.match(image ?? '', /^sha256:[a-f0-9]{64}$/, 'Set AGENTGATE_DOCKER_RUNNER_IMAGE to a reviewed local image ID.');
const server = createApp({ sandbox: createSandboxRunner(image) }).listen(0, '127.0.0.1');
await once(server, 'listening');

try {
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port;
  function post(route, data) {
    return globalThis.fetch(url + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
  }

  const preset = await (await globalThis.fetch(url + '/api/demo/preset')).json();
  const scan = await post('/api/scan', preset.scanRequest);
  assert.equal(scan.status, 200);
  const stream = await scan.text();
  const event = stream.split('\n\n').find((part) => part.startsWith('event: report\ndata: '));
  assert.ok(event, stream);
  const report = JSON.parse(event.slice('event: report\ndata: '.length));
  assert.equal(report.sandbox.status, 'completed', report.sandbox.summary);
  assert.equal(report.sandbox.complianceTranscript.length, 2);
  assert.ok(report.sandbox.complianceTranscript.every(({ outcome }) => outcome === 'passed'));
  process.stdout.write('Docker MCP handshake and tool listing passed.\n');

  for (const ruleId of ['tool-input-schema', 'hardcoded-credential']) {
    const finding = report.findings.find((item) => item.ruleId === ruleId);
    assert.ok(finding);
    const response = await post('/api/remediate', { auditId: report.auditId, findingId: finding.id });
    assert.equal(response.status, 200, await response.clone().text());
    const { patch, bundle } = await response.json();
    assert.equal(patch.verification.before.status, 'failed', patch.verification.before.summary);
    assert.equal(patch.verification.after.status, 'passed', patch.verification.after.summary);
    assert.equal(bundle.remediationVerified, true);
    process.stdout.write(ruleId + ': baseline failed and patched regression passed inside Docker.\n');
  }
} finally {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
