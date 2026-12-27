// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { App } from '../src/App';
import { api, downloadBundle, type Audit, type Remediation } from '../src/api';
vi.mock('../src/api', () => ({
  api: { scan: vi.fn(), patch: vi.fn() },
  downloadBundle: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const check = {
  checkId: 'workspace-boundary',
  source: 'sandbox' as const,
  outcome: 'failed' as const,
  expected: 'Stay within workspace',
  observed: 'Canary read accepted',
};
const audit: Audit = {
  report: {
    auditId: 'audit-test',
    schemaVersion: '1.0.0',
    ruleSetVersion: '1',
    createdAt: '2026-12-26T00:00:00Z',
    target: { name: 'notes-mcp', sourceRevision: 'demo' },
    sandbox: {
      status: 'completed',
      summary: 'Complete',
      complianceTranscript: [check],
    },
    findings: [
      {
        id: 'f1',
        ruleId: 'filesystem-allowlist',
        title: 'Missing workspace boundary',
        description: 'The canary was accessible.',
        severity: 'high',
        owaspAgenticId: 'ASI02',
        location: { file: 'policy.mts', line: 2, column: 1 },
        complianceTranscript: [check],
      },
    ],
  },
  checks: [
    {
      ...check,
      request: { method: 'tools/call' },
      response: { disposition: 'accepted' },
    },
  ],
};
const patch: Remediation = {
  checks: [{ ...check, outcome: 'passed' }],
  verified: true,
  summary: 'Verified in Docker',
  patch: {
    schemaVersion: '1.0.0',
    auditId: 'audit-test',
    findingId: 'f1',
    unifiedDiff: 'diff --git a/policy.mts b/policy.mts',
    regressionTestFile: {
      path: '.agentgate/regression/demo.test.mjs',
      content: 'test("scope", () => {});',
    },
    verification: {
      before: {
        status: 'failed',
        summary: 'Failed',
        complianceTranscript: [check],
      },
      after: {
        status: 'passed',
        summary: 'Passed',
        complianceTranscript: [{ ...check, outcome: 'passed' }],
      },
    },
  },
};
test('scans the preset, displays evidence, verifies the patch, then exports', async () => {
  vi.mocked(api.scan).mockImplementation(async (_, progress) => {
    progress('static');
    progress('boot');
    progress('checks');
    progress('mapping');
    return audit;
  });
  vi.mocked(api.patch).mockResolvedValue(patch);
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: /Run Sandboxed/ }));
  await screen.findByText('workspace-boundary');
  fireEvent.click(screen.getByRole('button', { name: 'Static findings' }));
  expect(screen.getByText('policy.mts:2')).toBeTruthy();
  const download = screen.getByRole('button', {
    name: /Export Verified/,
  }) as HTMLButtonElement;
  expect(download.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: /Auto-Patch/ }));
  expect(await screen.findByText('Docker verification passed')).toBeTruthy();
  expect(screen.getByText(patch.patch.regressionTestFile.content)).toBeTruthy();
  fireEvent.click(download);
  expect(downloadBundle).toHaveBeenCalledWith(patch);
  fireEvent.click(screen.getByRole('button', { name: 'Boundary checks' }));
  expect(screen.getByText('passed')).toBeTruthy();
});
test('keeps unverified output unavailable for export', async () => {
  vi.mocked(api.scan).mockResolvedValue(audit);
  vi.mocked(api.patch).mockResolvedValue({ ...patch, verified: false });
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: /Run Sandboxed/ }));
  fireEvent.click(await screen.findByRole('button', { name: /Auto-Patch/ }));
  await screen.findByText('Verification incomplete');
  expect(
    (
      screen.getByRole('button', {
        name: /Export Verified/,
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});
test('a failed scan can be retried without stale evidence', async () => {
  vi.mocked(api.scan)
    .mockRejectedValueOnce(new Error('Docker unavailable'))
    .mockResolvedValueOnce(audit);
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: /Run Sandboxed/ }));
  expect((await screen.findByRole('alert')).textContent).toContain(
    'Docker unavailable',
  );
  fireEvent.click(screen.getByRole('button', { name: /Run Sandboxed/ }));
  await waitFor(() =>
    expect(screen.getByText('workspace-boundary')).toBeTruthy(),
  );
  expect(screen.queryByRole('alert')).toBeNull();
});
