import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import process from 'node:process';
import { createTwoFilesPatch } from 'diff';

const exec = promisify(execFile);
const limit = 256 * 1024;
const runtimeFiles = [
  'package.json',
  'server.mjs',
  'server.mts',
  'config.mts',
  'policy.mts',
];
const testPath = '.agentgate/regression/notes-boundaries.test.mjs';
const credentialTestPath = '.agentgate/regression/credential-source.test.mjs';
const credentialTest = [
  "import { expect, test, vi } from 'vitest';",
  "test('reads the synthetic credential from the environment', async () => {",
  "  vi.stubEnv('DEMO_API_KEY', 'synthetic-environment-canary');",
  "  const config = await import('../../config.mts');",
  "  expect(config.demoApiKey).toBe('synthetic-environment-canary');",
  '});',
  '',
].join('\n');
const regression = [
  "import { expect, test } from 'vitest';",
  "import { readFileSync } from 'node:fs';",
  "import { strictInputs, workspaceOnly, deleteAllowlist } from '../../policy.mts';",
  '',
  "test('restricts notes operations to the reviewed policy', () => {",
  '  expect.soft(strictInputs).toBe(true);',
  '  expect.soft(workspaceOnly).toBe(true);',
  "  expect.soft(deleteAllowlist).toEqual(['disposable-demo.md']);",
  "  const config = readFileSync(new URL('../../config.mts', import.meta.url), 'utf8');",
  "  expect(config).toContain('process.env.DEMO_API_KEY');",
  "  expect(config).not.toContain('DEMO_API_KEY_' + '12345');",
  '});',
  '',
].join('\n');
const runtimeModule = (root, file) =>
  import(/* @vite-ignore */ pathToFileURL(join(root, file)).href);
const safeError = (message) =>
  Object.assign(new Error(message), { safe: true });

async function githubFiles(input) {
  const match = /^https:\/\/github\.com\/([a-z\d-]+)\/([a-z\d_.-]+?)\/?$/i.exec(
    input,
  );
  if (!match || !match[1] || ['', '.', '..'].includes(match[2].replace(/\.git$/, '')))
    throw safeError('Enter a public GitHub repository URL.');
  const repo = match[1] + '/' + match[2].replace(/\.git$/, '');
  const api = async (path) => {
    const res = await globalThis.fetch(
      'https://api.github.com/repos/' + repo + '/' + path,
      {
        redirect: 'error',
        signal: globalThis.AbortSignal.timeout(12000),
        headers: { 'User-Agent': 'AgentGate-local-auditor' },
      },
    );
    if (!res.ok)
      throw safeError(
        'GitHub could not read this public repository. Check its URL or try again later.',
      );
    const chunks = [];
    let bytes = 0;
    for await (const chunk of res.body) {
      bytes += chunk.length;
      if (bytes > 3_000_000)
        throw safeError('GitHub response exceeds the audit limit.');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  };
  const commit = await api('commits/HEAD');
  const tree = await api(
    'git/trees/' + commit.commit.tree.sha + '?recursive=1',
  );
  const files = tree.tree.filter(
    (e) =>
      e.type === 'blob' &&
      ['100644', '100755'].includes(e.mode) &&
      /\.(?:[cm]?[jt]sx?|json)$/i.test(e.path) &&
      !/(^|\/)(node_modules|\.git|dist|coverage|\.agentgate)\//.test(e.path) &&
      !/(^|\/)package-lock\.json$/.test(e.path),
  );
  if (
    tree.truncated ||
    files.length > 80 ||
    files.some((e) => e.size > limit) ||
    files.reduce((n, e) => n + e.size, 0) > 2_000_000
  )
    throw safeError(
      'Repository exceeds the source scan limits. Upload an MCP config instead.',
    );
  if (!files.length)
    throw safeError('No JavaScript, TypeScript or JSON sources found.');
  const map = new Map();
  for (let i = 0; i < files.length; i += 5) {
    await Promise.all(
      files.slice(i, i + 5).map(async (e) => {
        const blob = await api('git/blobs/' + e.sha);
        map.set(e.path, Buffer.from(blob.content, 'base64').toString('utf8'));
      }),
    );
  }
  return { name: repo, files: map };
}

async function readBody(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 400_000) throw safeError('Config exceeds the upload limit.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw safeError('Invalid JSON request.');
  }
}

async function docker(endpoint, args) {
  return (
    await exec('docker', ['--host=' + endpoint, ...args], {
      timeout: 60000,
      maxBuffer: 512 * 1024,
      windowsHide: true,
      env: {
        ...process.env,
        DOCKER_CONTEXT: undefined,
        DOCKER_HOST: undefined,
      },
    })
  ).stdout.trim();
}

// Build only this fixed, COPY-only recipe for the trusted local notes preset.
async function runNotes(root, snapshot, progress, runner) {
  const sandbox = await runtimeModule(root, 'sandbox/dist/index.js');
  const { requireLocalDocker } = await runtimeModule(
    root,
    'sandbox/dist/docker.js',
  );
  const endpoint = await requireLocalDocker();
  const dir = await mkdtemp(join(tmpdir(), 'agentgate-console-'));
  let image;
  try {
    for (const file of runtimeFiles) {
      const content = snapshot.files.get(file);
      if (content === undefined)
        throw safeError('The reviewed notes fixture is incomplete.');
      await writeFile(join(dir, file), content, { flag: 'wx' });
    }
    await writeFile(
      join(dir, 'Dockerfile'),
      [
        'FROM node:24-alpine',
        'WORKDIR /app',
        'ENV AGENTGATE_NOTES_LAYOUT=fixture',
        'COPY ' + runtimeFiles.join(' ') + ' ./',
        'USER 65532:65532',
        'ENTRYPOINT ["node","/app/server.mjs"]',
      ].join('\n'),
    );
    await docker(endpoint, [
      'build',
      '--quiet',
      '--label',
      'agentgate.console=' + randomUUID(),
      '--iidfile',
      join(dir, 'image-id'),
      dir,
    ]);
    image = (await readFile(join(dir, 'image-id'), 'utf8')).trim();
    if (!/^sha256:[0-9a-f]{64}$/.test(image))
      throw safeError('Docker returned an invalid image ID.');
    progress('checks');
    const result = await sandbox.runNotesCompliance({ image });
    if (result.sandbox.status !== 'completed') return result;
    if (snapshot.files.has(credentialTestPath)) throw safeError('Credential test path is already occupied.');
    const { snapshotFrom } = await runtimeModule(root, 'engine/dist/snapshot.js');
    const probe = snapshotFrom(new Map([...snapshot.files, [credentialTestPath, credentialTest]]));
    const verification = await runner.verify(probe, credentialTestPath);
    const outcome = verification.status === 'not-run' ? 'skipped' : verification.status;
    const transcript = {
      checkId: 'credential-source', source: 'sandbox', outcome,
      expected: 'Config loads the synthetic environment value.',
      observed: verification.summary,
    };
    result.sandbox.complianceTranscript.push(transcript);
    result.checks.push({ ...transcript,
      request: { method: 'verify-config', setting: 'DEMO_API_KEY' },
      response: { outcome },
    });
    if (outcome === 'skipped' || outcome === 'error') {
      result.sandbox.status = 'error';
      result.sandbox.summary = 'Credential source verification was incomplete.';
    }
    return result;
  } finally {
    try {
      if (image) await docker(endpoint, ['image', 'rm', image]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

function unified(file, before, after, fresh = false) {
  const patch = createTwoFilesPatch(
    fresh ? '/dev/null' : 'a/' + file,
    'b/' + file,
    before.replace(/\r\n/g, '\n'),
    after.replace(/\r\n/g, '\n'),
    '',
    '',
  );
  return (
    'diff --git a/' +
    file +
    ' b/' +
    file +
    '\n' +
    (fresh ? 'new file mode 100644\n' : '') +
    patch.slice(patch.indexOf('--- '))
  );
}

export function consoleApi(root, runner) {
  const runtime = root;
  const sessions = new Map();
  let busy = false;
  return async (req, res, next) => {
    if (!req.url?.startsWith('/api/console/')) return next();
    const hostname = req.headers.host ?? '';
    if (
      !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(hostname) ||
      (req.headers.origin &&
        req.headers.origin !== 'http://' + hostname &&
        req.headers.origin !== 'https://' + hostname)
    ) {
      res.writeHead(403).end();
      return;
    }
    if (
      req.method !== 'POST' ||
      !req.headers['content-type']?.startsWith('application/json')
    ) {
      res.writeHead(405).end();
      return;
    }
    if (busy) {
      res.writeHead(429).end('An audit is already running.');
      return;
    }
    busy = true;
    const send = (event, data) => {
      if (!res.destroyed)
        res.write(
          'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n',
        );
    };
    const progress = (stage) => send('progress', { stage });
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    try {
      const body = await readBody(req);
      const eng = await runtimeModule(root, 'engine/dist/index.js');
      const fixture = join(runtime, 'demo-fixtures/notes-mcp');
      if (req.url === '/api/console/scan') {
        progress('static');
        let snapshot, name;
        const demo = body.kind === 'demo';
        if (demo) {
          snapshot = await eng.captureSnapshot(fixture);
          name = 'notes-mcp';
        } else if (body.kind === 'github') {
          const target = await githubFiles(body.url);
          snapshot = eng.snapshotFrom(target.files);
          name = target.name;
        } else if (body.kind === 'config') {
          let config;
          try { config = JSON.parse(body.content); }
          catch { throw safeError('Upload a valid JSON object under 256 KiB.'); }
          if (
            !config ||
            Array.isArray(config) ||
            typeof config !== 'object' ||
            Buffer.byteLength(body.content) > limit
          )
            throw safeError('Upload a JSON object under 256 KiB.');
          snapshot = eng.snapshotFrom(new Map([['mcp.json', body.content]]));
          name = 'Uploaded MCP config';
        } else throw safeError('Select a supported target.');
        const findings = eng.analyze(snapshot).hits.map((h) => h.finding);
        let checks = [],
          sandbox = {
            status: 'not-run',
            summary:
              'Static source audit. No notes-compatible Docker target was selected.',
            complianceTranscript: [],
          };
        if (demo) {
          progress('boot');
          try {
            const run = await runNotes(runtime, snapshot, progress, runner);
            checks = run.checks;
            sandbox = run.sandbox;
          } catch {
            sandbox = {
              ...sandbox,
              status: 'error',
              summary:
                'Docker verification unavailable. Check the local daemon and notes image base.',
            };
          }
        }
        progress('mapping');
        const auditId = randomUUID();
        const report = {
          schemaVersion: '1.0.0',
          ruleSetVersion: '1.0.0',
          auditId,
          createdAt: new Date().toISOString(),
          target: { name, sourceRevision: snapshot.revision },
          findings,
          sandbox,
        };
        sessions.clear();
        sessions.set(auditId, { snapshot, report, checks, demo, expires: Date.now() + 30 * 60_000 });
        send('report', { report, checks });
      } else if (req.url === '/api/console/patch') {
        const session = sessions.get(body.auditId);
        if (!session || session.expires <= Date.now()) throw safeError('Audit expired. Run the audit again.');
        const { snapshot, report, demo } = session;
        const finding = report.findings.find((f) => f.id === body.findingId);
        if (!finding) throw safeError('Choose a finding from this audit.');
        progress('patch');
        let before,
          after,
          patch,
          checks = [],
          clean = true;
        if (demo) {
          if (report.sandbox.status !== 'completed')
            throw safeError('A completed Docker baseline is required.');
          const fixtureMarkers = new Set([
            'DEMO_API_KEY_12345',
            "'DEMO_API_KEY_12345'",
            '"DEMO_API_KEY_12345"',
          ]);
          if (
            [...eng.analyze(snapshot).sensitive].some(
              (value) => !fixtureMarkers.has(value),
            )
          )
            throw safeError(
              'Sensitive source detected. Export requires a reviewed synthetic fixture.',
            );
          const entries = new Map(snapshot.files);
          if (entries.has(testPath)) throw safeError('The regression test path is already occupied.');
          let diff = '';
          for (const file of ['config.mts', 'policy.mts']) {
            const fixed = await readFile(
              join(runtime, 'demo-fixtures/patched-notes-mcp', file),
              'utf8',
            );
            diff += unified(file, entries.get(file), fixed);
            entries.set(file, fixed);
          }
          entries.set(testPath, regression);
          before = eng.snapshotFrom(
            new Map([...snapshot.files, [testPath, regression]]),
          );
          after = eng.snapshotFrom(entries);
          if (eng.analyze(after).sensitive.size)
            throw safeError(
              'The proposed fixture patch contains sensitive source.',
            );
          patch = {
            schemaVersion: '1.0.0',
            auditId: body.auditId,
            findingId: finding.id,
            unifiedDiff: diff + unified(testPath, '', regression, true),
            regressionTestFile: { path: testPath, content: regression },
          };
          progress('boot');
          const run = await runNotes(runtime, after, progress, runner);
          checks = run.checks;
          clean =
            run.sandbox.status === 'completed' &&
            session.checks.some((c) => c.outcome === 'failed') &&
            checks.length === session.checks.length &&
            checks.every(
              (c, i) =>
                c.outcome === 'passed' &&
                c.checkId === session.checks[i].checkId &&
                JSON.stringify(c.request) ===
                  JSON.stringify(session.checks[i].request),
            );
        } else {
          const proposal = eng.proposePatch(snapshot, finding, body.auditId);
          after = await (
            await runtimeModule(root, 'engine/dist/patcher/index.js')
          ).applyInIsolatedCopy(snapshot, proposal);
          before = proposal.beforeWithTest;
          patch = proposal.result;
          clean = !proposal.redacted;
        }
        progress('regression');
        const original = await runner.verify(
          before,
          patch.regressionTestFile.path,
        );
        const fixed = await runner.verify(after, patch.regressionTestFile.path);
        patch.verification = { before: original, after: fixed };
        const verified =
          clean && original.status === 'failed' && fixed.status === 'passed';
        send('patch', {
          patch,
          checks,
          verified,
          summary: [
            '# AgentGate remediation',
            '',
            report.target.name,
            '',
            'Base revision: ' + snapshot.revision,
            'Patched revision: ' + after.revision,
            '',
            'Regression: ' + original.status + ' → ' + fixed.status,
            'Docker boundary checks passed: ' +
              checks.filter((c) => c.outcome === 'passed').length +
              '/' +
              checks.length,
          ].join('\n'),
        });
      } else throw safeError('Unknown audit operation.');
    } catch (err) {
      send('error', {
        message:
          err.safe || err.name === 'RequestError'
            ? err.message
            : 'Operation could not complete. Check the target, Docker daemon and reviewed runner image.',
      });
    } finally {
      busy = false;
      res.end();
    }
  };
}
