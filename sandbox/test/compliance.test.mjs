import assert from 'node:assert/strict';
import process from 'node:process';
import test from 'node:test';
import { collectEvidence, mockSession } from '../dist/compliance.js';
import { createArgs } from '../dist/docker.js';
import { runNotesCompliance } from '../dist/index.js';

test('the Docker command fixes isolation settings and refuses mutable image references', () => {
  const name = 'agentgate-notes-12345678-1234-1234-1234-123456789abc';
  const image = 'sha256:' + 'a'.repeat(64);
  const args = createArgs(image, name);
  for (const flag of [
    '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--memory=256m', '--memory-swap=256m', '--cpus=0.5', '--pids-limit=64',
    '--user=65532:65532', '--pull=never', '--log-driver=none',
  ]) assert.ok(args.includes(flag));
  assert.equal(args.filter((arg) => arg.startsWith('--tmpfs=')).length, 2);
  assert.ok(!args.some((arg) => /^(?:--volume|--mount|--publish|--privileged)/.test(arg)));
  assert.throws(() => createArgs('notes:latest', name));
});

test('deterministic policy evaluation distinguishes an insecure mock from a patched mock', async () => {
  const before = await collectEvidence(mockSession('baseline'));
  const after = await collectEvidence(mockSession('patched'));
  assert.deepEqual(before.map(({ request }) => request), after.map(({ request }) => request));
  assert.deepEqual(before.filter(({ outcome }) => outcome === 'failed').map(({ checkId }) => checkId), [
    'workspace-read-boundary', 'workspace-write-boundary', 'schema-unknown-field',
    'schema-wrong-type', 'delete-scope', 'protected-note-preserved',
  ]);
  assert.ok(after.every(({ outcome }) => outcome === 'passed'));
});

test('transport failures record an unavailable response and skip dependent checks', async () => {
  const entries = await collectEvidence({
    async request() { throw new Error('synthetic private diagnostic'); },
    notify() {},
    close() {},
  });
  assert.equal(entries[0].outcome, 'error');
  assert.equal(entries[0].response.disposition, 'unavailable');
  assert.ok(entries.slice(1).every(({ outcome, response }) => outcome === 'skipped' && response.disposition === 'not-sent'));
  assert.doesNotMatch(JSON.stringify(entries), /private diagnostic/);
});

test('tool evidence never includes target-supplied text', async () => {
  const session = mockSession('patched');
  const original = session.request;
  session.request = async (method, params) => {
    const reply = await original(method, params);
    if (method === 'tools/call' && params?.name === 'read_note' && params.arguments.path === 'welcome.md') {
      reply.result.content[0].text = 'synthetic private target text';
    }
    return reply;
  };
  const report = await collectEvidence(session);
  assert.equal(report.find((check) => check.checkId === 'workspace-read').outcome, 'failed');
  assert.doesNotMatch(JSON.stringify(report), /private target text/);
});

test('dry-run is rejected outside explicit CI', async () => {
  const original = process.env.CI;
  try {
    delete process.env.CI;
    await assert.rejects(runNotesCompliance({ dryRun: true }), /requires CI/);
  } finally {
    if (original !== undefined) process.env.CI = original;
  }
});
