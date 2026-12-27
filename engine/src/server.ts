import { randomUUID } from 'node:crypto';
import { basename, delimiter, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express, { type ErrorRequestHandler } from 'express';
import { consoleApi } from '../http/console.mjs';
import { z } from 'zod';
import { analyze } from './analyzer/index.js';
import { ruleSetVersion, schemaVersion, type AuditReport, type Verification } from './contracts.js';
import { applyInIsolatedCopy, proposePatch } from './patcher/index.js';
import { createSandboxRunner, type SandboxRunner } from './sandbox-runner.js';
import { authorizedPath, captureSnapshot, RequestError } from './snapshot.js';

const demoId = 'notes-mcp';
const defaultDemo = fileURLToPath(new URL('../../demo-fixtures/notes-mcp/', import.meta.url));
const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
const scanBody = z.union([z.strictObject({ preset: z.literal(demoId) }), z.strictObject({ path: z.string().min(1).max(4096) })]);
const patchBody = z.strictObject({ auditId: identifier, findingId: identifier });
const auditRetentionMs = 30 * 60 * 1_000;
const maxAudits = 32;

export interface AppOptions {
  allowedRoots?: readonly string[];
  demoDirectory?: string;
  sandbox?: SandboxRunner;
}

function input<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new RequestError(400, 'Request body does not match the endpoint contract.');
  return parsed.data;
}

function publicError(error: unknown): { status: number; error: string } {
  if (error instanceof RequestError) return { status: error.status, error: error.message };
  if (error instanceof Error && 'status' in error && (error.status === 400 || error.status === 413)) {
    return { status: error.status, error: error.status === 413 ? 'Request body is too large.' : 'Malformed JSON request.' };
  }
  return { status: 500, error: 'AgentGate could not complete the request.' };
}

export function createApp(options: AppOptions = {}) {
  const app = express();
  const sandbox = options.sandbox ?? createSandboxRunner(undefined);
  const root = resolve(options.demoDirectory ?? defaultDemo);
  const audits = new Map<string, { report: AuditReport; directory: string; expires: number }>();
  let active = false;
  app.disable('x-powered-by');
  app.use(consoleApi(fileURLToPath(new URL('../../', import.meta.url)), sandbox));
  app.use(express.json({ limit: '16kb' }));
  // The standalone engine binds to loopback. Refuse cross-origin browser requests
  // by default; deployments can put an authenticated same-origin proxy in front of it.
  app.use((req, _res, next) => {
    const origin = req.get('origin');
    const host = req.get('host');
    try {
      const address = new URL('http://' + host);
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname) || address.host !== host ||
          (origin && new URL(origin).host !== host)) throw new Error();
    } catch {
      next(new RequestError(403, 'Engine requests require a same-origin loopback host.'));
      return;
    }
    next();
  });

  app.get('/api/demo/preset', (_req, res) => {
    res.json({
      id: demoId, name: 'Notes MCP', description: 'Synthetic notes server with deliberate policy gaps.',
      estimatedDurationSeconds: 90, requiresLogin: false, scanRequest: { preset: demoId },
    });
  });

  app.post('/api/scan', async (req, res) => {
    const body = input(scanBody, req.body);
    if (active) throw new RequestError(429, 'The engine already has an audit operation in progress.');
    active = true;
    try {
      const directory = 'preset' in body ?
        await authorizedPath(root, [root]) : await authorizedPath(body.path, options.allowedRoots ?? []);
      res.set({
        'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff',
      });
      res.flushHeaders();
      const send = (event: string, data: unknown) => {
        if (!res.destroyed) res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
      };
      try {
        send('progress', { stage: 'snapshot' });
        const snapshot = await captureSnapshot(directory);
        send('progress', { stage: 'static' });
        const { hits } = analyze(snapshot);
        send('progress', { stage: 'sandbox', findings: hits.length });
        const evidence = await sandbox.scan(snapshot);
        const report: AuditReport = {
          schemaVersion, ruleSetVersion, auditId: randomUUID(), createdAt: new Date().toISOString(),
          target: { name: 'preset' in body ? demoId : basename(directory), sourceRevision: snapshot.revision },
          findings: hits.map(({ finding }) => finding), sandbox: evidence,
        };
        for (const [id, entry] of audits) if (entry.expires <= Date.now()) audits.delete(id);
        if (audits.size >= maxAudits) {
          const oldest = audits.keys().next().value;
          if (oldest) audits.delete(oldest);
        }
        audits.set(report.auditId, { report, directory, expires: Date.now() + auditRetentionMs });
        send('report', report);
      } catch (error) {
        send('error', publicError(error));
      } finally {
        res.end();
      }
    } finally {
      active = false;
    }
  });

  app.post('/api/remediate', async (req, res) => {
    const { auditId, findingId } = input(patchBody, req.body);
    const record = audits.get(auditId);
    if (!record || record.expires <= Date.now()) throw new RequestError(404, 'Audit was not found or has expired.');
    const finding = record.report.findings.find(({ id }) => id === findingId);
    if (!finding) throw new RequestError(404, 'Finding was not found in this audit.');
    if (active) throw new RequestError(429, 'The engine already has an audit operation in progress.');
    active = true;
    try {
      const directory = await authorizedPath(record.directory, [root, ...(options.allowedRoots ?? [])]);
      const original = await captureSnapshot(directory);
      if (original.revision !== record.report.target.sourceRevision) {
        throw new RequestError(409, 'The target source changed. Run a new audit before remediation.');
      }
      const proposal = proposePatch(original, finding, auditId);
      const applied = await applyInIsolatedCopy(original, proposal);
      const testPath = proposal.result.regressionTestFile.path;
      const verify = async (snapshot: typeof original): Promise<Verification> => {
        try {
          return await sandbox.verify(snapshot, testPath);
        } catch {
          return { status: 'error', summary: 'Sandbox verification could not be completed.', complianceTranscript: [] };
        }
      };
      const before = await verify(proposal.beforeWithTest);
      const after = await verify(applied);
      res.json({
        patch: { ...proposal.result, verification: { before, after } },
        bundle: {
          title: 'AgentGate: ' + finding.title,
          body: [
            finding.description,
            'Source revision: ' + original.revision,
            'Rule: ' + finding.ruleId + ' (' + finding.owaspAgenticId + ')',
            'Sandbox regression: before ' + before.status + ', after ' + after.status + '.',
          ].join('\n\n'),
          files: proposal.touchedFiles,
          auditId, findingId, beforeRevision: original.revision, afterRevision: applied.revision,
          patchFile: { path: 'agentgate.patch', content: proposal.result.unifiedDiff, applyable: !proposal.redacted },
          redacted: proposal.redacted,
          remediationVerified: before.status === 'failed' && after.status === 'passed',
        },
      });
    } finally {
      active = false;
    }
  });

  const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (res.headersSent) { next(error); return; }
    const response = publicError(error);
    res.status(response.status).json({ error: response.error });
  };
  app.use(errorHandler);
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = z.coerce.number().int().min(1).max(65535).parse(process.env.AGENTGATE_PORT ?? 3030);
  const app = createApp({
    allowedRoots: process.env.AGENTGATE_TARGET_ROOTS?.split(delimiter).filter(Boolean) ?? [],
    sandbox: createSandboxRunner(process.env.AGENTGATE_DOCKER_RUNNER_IMAGE),
  });
  app.listen(port, '127.0.0.1', () => {
    process.stdout.write('AgentGate engine listening on http://127.0.0.1:' + port + '\n');
  });
}
