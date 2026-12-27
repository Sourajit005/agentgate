import { strToU8, zipSync } from 'fflate';
import type {
  AuditReport,
  PatchResult,
  ComplianceCheck,
} from '../../engine/src/contracts';

export type Target =
  | { kind: 'demo' }
  | { kind: 'github'; url: string }
  | { kind: 'config'; content: string };
export type Check = ComplianceCheck & { request?: unknown; response?: unknown };
export interface Audit {
  report: AuditReport;
  checks: Check[];
}
export interface Remediation {
  patch: PatchResult;
  checks: Check[];
  verified: boolean;
  summary: string;
}
export type Progress = (stage: string) => void;

async function stream<T>(
  route: string,
  body: unknown,
  resultName: string,
  progress: Progress,
): Promise<T> {
  const response = await fetch('/api/console/' + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (
    !response.ok ||
    !response.body ||
    !response.headers.get('content-type')?.includes('text/event-stream')
  ) {
    throw new Error(
      response.status === 429
        ? 'Another audit is running.'
        : 'The local audit service is unavailable.',
    );
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      buffer = buffer.replaceAll('\r\n', '\n');
      let end;
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const lines = buffer.slice(0, end).split('\n');
        buffer = buffer.slice(end + 2);
        const event = lines
          .find((l) => l.startsWith('event:'))
          ?.slice(6)
          .trim();
        const payload = lines
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n');
        if (!payload) continue;
        const data = JSON.parse(payload);
        if (event === 'error')
          throw new Error(data.message || 'Audit operation failed.');
        if (event === 'progress') progress(data.stage);
        if (event === resultName) return data as T;
      }
      if (done)
        throw new Error('The audit stream closed before a result arrived.');
    }
  } finally {
    await reader.cancel();
  }
}

export const api = {
  scan: (target: Target, progress: Progress) =>
    stream<Audit>('scan', target, 'report', progress),
  patch: (auditId: string, findingId: string, progress: Progress) =>
    stream<Remediation>('patch', { auditId, findingId }, 'patch', progress),
};
export function downloadBundle(result: Remediation) {
  if (!result.verified) return;
  const file = result.patch.regressionTestFile;
  if (!/^\.agentgate\/regression\/[a-zA-Z0-9._-]+\.test\.mjs$/.test(file.path))
    throw new Error('Invalid regression test path.');
  const bytes = zipSync({
    'agentgate.patch': strToU8(result.patch.unifiedDiff),
    [file.path]: strToU8(file.content),
    'PR_SUMMARY.md': strToU8(result.summary),
  });
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(bytes)], { type: 'application/zip' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = 'agentgate-verified-pr.zip';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
