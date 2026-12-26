import { randomUUID } from 'node:crypto';
import { collectEvidence, mockSession, unavailableEvidence, type CheckEvidence, type ComplianceCheck } from './compliance.js';
import { attachContainer, createContainer, DockerAbsent, inspectImage, removeContainer, requireLocalDocker } from './docker.js';
import { StdioMcp } from './mcp.js';

export type { CheckEvidence, ComplianceCheck } from './compliance.js';

export interface NotesAuditOptions {
  image?: string;
  dryRun?: boolean;
  mockProfile?: 'baseline' | 'patched';
  signal?: AbortSignal;
}

export interface NotesAudit {
  mode: 'docker' | 'ci-dry-run';
  sandbox: {
    status: 'not-run' | 'completed' | 'error';
    summary: string;
    complianceTranscript: ComplianceCheck[];
  };
  checks: CheckEvidence[];
  cleanup: { status: 'removed' | 'failed' | 'not-created'; containerId?: string };
}

function project(checks: CheckEvidence[], mock: boolean): ComplianceCheck[] {
  return checks.map(({ checkId, source, expected, observed, outcome }) => ({
    checkId, source, expected,
    observed: mock ? 'Simulated response. No Docker target was checked.' : observed,
    outcome: mock ? 'skipped' : outcome,
  }));
}

export async function runNotesCompliance(options: NotesAuditOptions): Promise<NotesAudit> {
  if (options.dryRun && process.env.CI !== 'true') throw new Error('Dry-run requires CI=true.');
  if (options.mockProfile && !options.dryRun) throw new Error('A mock profile requires dry-run.');
  let endpoint: string;
  try {
    endpoint = await requireLocalDocker();
  } catch (error) {
    if (!(error instanceof DockerAbsent) || !options.dryRun) throw error;
    const checks = await collectEvidence(mockSession(options.mockProfile ?? 'baseline'));
    return {
      mode: 'ci-dry-run', checks, cleanup: { status: 'not-created' },
      sandbox: { status: 'not-run', summary: 'Docker was unavailable. Check evidence is simulated.', complianceTranscript: project(checks, true) },
    };
  }
  if (options.dryRun) throw new Error('Dry-run is unavailable when Docker is running.');
  if (!options.image) throw new Error('Provide the reviewed local target image ID.');
  await inspectImage(endpoint, options.image);

  const name = 'agentgate-notes-' + randomUUID();
  let containerId: string | undefined;
  let removed: boolean;
  let checks: CheckEvidence[];
  let session: StdioMcp | undefined;
  const stop = () => session?.close();
  options.signal?.throwIfAborted();
  options.signal?.addEventListener('abort', stop, { once: true });
  try {
    containerId = await createContainer(endpoint, options.image, name);
    options.signal?.throwIfAborted();
    session = new StdioMcp(attachContainer(endpoint, containerId));
    checks = await collectEvidence(session);
  } catch {
    checks = unavailableEvidence();
  } finally {
    options.signal?.removeEventListener('abort', stop);
    session?.close();
    removed = await removeContainer(endpoint, name);
  }
  const incomplete = !removed || checks.some(({ outcome }) => outcome === 'error' || outcome === 'skipped');
  return {
    mode: 'docker', checks,
    cleanup: { status: removed ? 'removed' : 'failed', ...(containerId ? { containerId } : {}) },
    sandbox: {
      status: incomplete ? 'error' : 'completed',
      summary: !removed ? 'Docker container cleanup could not be confirmed.' : incomplete ?
        'The isolated target did not complete the compliance checks.' : 'Docker policy checks completed.',
      complianceTranscript: project(checks, false),
    },
  };
}
