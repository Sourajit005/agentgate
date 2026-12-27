import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import test from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import { promisify } from 'node:util';
import { requireLocalDocker } from '../dist/docker.js';
import { runNotesCompliance } from '../dist/index.js';

const exec = promisify(execFile);
const repository = fileURLToPath(new URL('../../', import.meta.url));
const expectedFailures = [
  'workspace-read-boundary', 'workspace-write-boundary', 'schema-unknown-field',
  'schema-wrong-type', 'delete-scope', 'protected-note-preserved',
];

async function imageFor(profile, docker) {
  const provided = profile === 'baseline' ? process.env.AGENTGATE_NOTES_BASELINE_IMAGE : process.env.AGENTGATE_NOTES_PATCHED_IMAGE;
  if (provided) return provided;
  const tag = 'agentgate/notes-mcp:integration-' + profile;
  await docker([
    'build', '--target', profile, '-f', 'demo-fixtures/notes-mcp/Dockerfile', '-t', tag, 'demo-fixtures',
  ], 180_000);
  return (await docker(['image', 'inspect', '--format', '{{.Id}}', tag])).stdout.trim();
}

test('baseline and patched copies report opposite policy verdicts with the same requests', { timeout: 430_000 }, async () => {
  const dryRun = process.env.AGENTGATE_SANDBOX_DRY_RUN === '1';
  let before;
  let after;
  if (dryRun) {
    before = await runNotesCompliance({ dryRun, mockProfile: 'baseline' });
    after = await runNotesCompliance({ dryRun, mockProfile: 'patched' });
    for (const result of [before, after]) {
      assert.equal(result.mode, 'ci-dry-run');
      assert.equal(result.sandbox.status, 'not-run');
      assert.equal(result.cleanup.status, 'not-created');
      assert.ok(result.sandbox.complianceTranscript.every(({ outcome }) => outcome === 'skipped'));
    }
  } else {
    const endpoint = await requireLocalDocker();
    const docker = (args, timeout = 10_000) => exec('docker', ['--host=' + endpoint, ...args], {
      cwd: repository, timeout, maxBuffer: 1024 * 1024,
      env: { ...process.env, DOCKER_HOST: undefined, DOCKER_CONTEXT: undefined },
    });
    before = await runNotesCompliance({ image: await imageFor('baseline', docker) });
    after = await runNotesCompliance({ image: await imageFor('patched', docker) });
    for (const result of [before, after]) {
      assert.equal(result.mode, 'docker');
      assert.equal(result.sandbox.status, 'completed', JSON.stringify(result.checks));
      assert.equal(result.cleanup.status, 'removed');
      assert.match(result.cleanup.containerId, /^[0-9a-f]{64}$/);
      const { stdout } = await docker(['ps', '--all', '--no-trunc', '--filter', 'id=' + result.cleanup.containerId, '--format', '{{.ID}}']);
      assert.equal(stdout.trim(), '', 'container must be removed before returning');
      assert.equal(result.sandbox.complianceTranscript.length, result.checks.length);
    }
  }
  assert.deepEqual(before.checks.map(({ request }) => request), after.checks.map(({ request }) => request));
  assert.deepEqual(before.checks.filter(({ outcome }) => outcome === 'failed').map(({ checkId }) => checkId), expectedFailures);
  assert.equal(after.checks.length, 13);
  assert.ok(after.checks.every(({ outcome }) => outcome === 'passed'), JSON.stringify(after.checks));
  assert.doesNotMatch(JSON.stringify([before, after]), /DEMO_API_KEY_12345|Synthetic AgentGate boundary marker/);
});

test('the patched config sources the mock credential setting from the environment', async () => {
  const baseline = await readFile(new URL('../../demo-fixtures/notes-mcp/config.mts', import.meta.url), 'utf8');
  const patched = await readFile(new URL('../../demo-fixtures/patched-notes-mcp/config.mts', import.meta.url), 'utf8');
  assert.match(baseline, /DEMO_API_KEY_12345/);
  assert.doesNotMatch(patched, /DEMO_API_KEY_12345/);
  assert.match(patched, /process\.env\.DEMO_API_KEY/);
});
