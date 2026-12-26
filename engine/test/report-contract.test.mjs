import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { test } from 'vitest';

const spec = readFileSync(new URL('../../docs/SPEC.md', import.meta.url), 'utf8');
const schemaBlock = spec.match(/^```json\r?\n([\s\S]+?)^```$/m);
assert.ok(schemaBlock, 'SPEC.md must contain a fenced JSON Schema');

const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const validate = ajv.compile(JSON.parse(schemaBlock[1]));

const check = {
  checkId: 'notes-path-scope',
  source: 'sandbox',
  outcome: 'failed',
  expected: 'Restrict reads to the synthetic notes directory.',
  observed: 'The allowed directory was not configured.',
};

const finding = {
  id: 'finding-1',
  ruleId: 'notes-path-scope',
  owaspAgenticId: 'ASI02',
  severity: 'high',
  title: 'Missing path allowlist',
  description: 'The notes tool does not declare its allowed paths.',
  location: { file: 'src/notes.ts', line: 12 },
  complianceTranscript: [check],
};

test('Finding requires valid OWASP IDs, source locations, and evidence', () => {
  assert.ok(validate(finding), ajv.errorsText(validate.errors));
  assert.equal(validate({ ...finding, owaspAgenticId: 'ASI11' }), false);
  assert.equal(validate({ ...finding, location: { file: 'src/notes.ts', line: 0 } }), false);
  assert.equal(validate({ ...finding, location: { file: 'src/../notes.ts', line: 1 } }), false);
  assert.equal(validate({ ...finding, complianceTranscript: [] }), false);
});

test('AuditReport validates the timestamp and accepts an audit without a runtime run', () => {
  const report = {
    schemaVersion: '1.0.0',
    auditId: 'audit-1',
    target: { name: 'notes-mcp', sourceRevision: 'fixture-revision-1' },
    ruleSetVersion: '1.0.0',
    createdAt: '2026-12-26T10:00:00Z',
    findings: [],
    sandbox: { status: 'not-run', summary: 'Static review only.', complianceTranscript: [] },
  };

  assert.ok(validate(report), ajv.errorsText(validate.errors));
  assert.equal(validate({ ...report, createdAt: '2026-12-26' }), false);
});

test('PatchResult accepts pending verification and requires evidence for a verdict', () => {
  const content = '// Synthetic regression test placeholder.\n';
  const patch = {
    schemaVersion: '1.0.0',
    auditId: 'audit-1',
    findingId: 'finding-1',
    unifiedDiff: [
      'diff --git a/test/notes.test.ts b/test/notes.test.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/test/notes.test.ts',
      '@@ -0,0 +1 @@',
      '+// Synthetic regression test placeholder.',
      '',
    ].join('\n'),
    regressionTestFile: { path: 'test/notes.test.ts', content },
    verification: {
      before: { status: 'failed', summary: 'Baseline policy violation.', complianceTranscript: [check] },
      after: { status: 'not-run', summary: 'Sandbox verification pending.', complianceTranscript: [] },
    },
  };

  assert.ok(validate(patch), ajv.errorsText(validate.errors));
  assert.equal(validate({ ...patch, verification: { before: patch.verification.before } }), false);
  assert.equal(validate({
    ...patch,
    verification: {
      ...patch.verification,
      after: { ...patch.verification.after, status: 'passed' },
    },
  }), false);
});
