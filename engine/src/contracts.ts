export const schemaVersion = '1.0.0';
export const ruleSetVersion = '1.0.0';

export interface ComplianceCheck {
  checkId: string;
  source: 'static' | 'sandbox';
  outcome: 'passed' | 'failed' | 'skipped' | 'error';
  expected: string;
  observed: string;
}

export interface Finding {
  id: string;
  ruleId: string;
  owaspAgenticId: 'ASI02' | 'ASI03' | 'ASI05';
  severity: 'low' | 'medium' | 'high' | 'critical';
  title: string;
  description: string;
  location: { file: string; line: number; column: number };
  complianceTranscript: ComplianceCheck[];
}

export interface SandboxRun {
  status: 'not-run' | 'completed' | 'error';
  summary: string;
  complianceTranscript: ComplianceCheck[];
}

export interface AuditReport {
  schemaVersion: typeof schemaVersion;
  auditId: string;
  target: { name: string; sourceRevision: string };
  ruleSetVersion: string;
  createdAt: string;
  findings: Finding[];
  sandbox: SandboxRun;
}

export interface Verification {
  status: 'not-run' | 'passed' | 'failed' | 'error';
  summary: string;
  complianceTranscript: ComplianceCheck[];
}

export interface PatchResult {
  schemaVersion: typeof schemaVersion;
  auditId: string;
  findingId: string;
  unifiedDiff: string;
  regressionTestFile: { path: string; content: string };
  verification: { before: Verification; after: Verification };
}
