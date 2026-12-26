import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { structuredPatch } from 'diff';
import ts from 'typescript';
import { analyze } from '../analyzer/index.js';
import type { Edit, Fix, Guard } from '../analyzer/types.js';
import { schemaVersion, type Finding, type PatchResult } from '../contracts.js';
import { policyDeclarations, policyFile, policySource, policyTypes } from '../policy-source.js';
import { captureSnapshot, RequestError, safePath, snapshotFrom, type Snapshot } from '../snapshot.js';

const pending = {
  status: 'not-run', summary: 'Sandbox verification is pending.', complianceTranscript: [],
} as const;

function applyEdits(source: string, edits: readonly Edit[]): string {
  let result = source;
  let limit = source.length;
  for (const { start, end, text } of [...edits].sort((a, b) => b.start - a.start || b.end - a.end)) {
    if (start < 0 || end < start || end > limit) throw new Error('Invalid patch edit range.');
    result = result.slice(0, start) + text + result.slice(end);
    limit = start;
  }
  return result;
}

function modulePath(file: string, imported: string): string {
  const rel = posix.relative(posix.dirname(file), imported);
  return rel.startsWith('../') ? rel : './' + rel;
}

function importGuard(file: string, content: string, guard: NonNullable<Fix['guard']>): Edit {
  const path = JSON.stringify(modulePath(file, policyFile));
  const line = guard.commonJs ?
    'const ' + guard.binding + (guard.typed ? ': typeof import(' + path + ').' + guard.name : '') +
      ' = require(' + path + ').' + guard.name + ';' :
    'import { ' + guard.name + ' as ' + guard.binding + ' } from ' + path + ';';
  const ast = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  const first = ast.statements.find((statement) =>
    !(ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)));
  const start = first?.getStart() ?? content.length;
  return { start, end: start, text: (first ? '' : '\n') + line + '\n' };
}

const guardAssertions: Record<Guard, string> = {
  approvedReadPath: `
  vi.stubEnv('AGENTGATE_ALLOWED_READ_ROOT', '');
  expect(() => policy.approvedReadPath('notes.txt')).toThrow('outside the configured policy');
  vi.stubEnv('AGENTGATE_ALLOWED_READ_ROOT', 'notes');
  expect(() => policy.approvedReadPath('/notes.txt')).toThrow('outside the configured policy');`,
  requiredEnv: `
  vi.stubEnv('AGENTGATE_REGRESSION_SECRET', '');
  expect(() => policy.requiredEnv('AGENTGATE_REGRESSION_SECRET')).toThrow('unset');
  vi.stubEnv('AGENTGATE_REGRESSION_SECRET', 'synthetic-regression-value');
  expect(policy.requiredEnv('AGENTGATE_REGRESSION_SECRET')).toBe('synthetic-regression-value');`,
  denyCapability: `
  expect(() => policy.denyCapability()).toThrow('disabled by policy');`,
  untrustedText: `
  expect(policy.untrustedText('plain note')).toBe('[Untrusted tool output]\\nplain note');
  expect(policy.untrustedText('x'.repeat(5000) + 'tail')).not.toContain('tail');
  expect(policy.untrustedText(String.fromCharCode(27) + 'note')).not.toContain(String.fromCharCode(27));`,
};

function regression(finding: Finding, fix: Fix): PatchResult['regressionTestFile'] {
  const path = '.agentgate/regression/' + finding.id + '.test.mjs';
  const source = JSON.stringify(modulePath(path, finding.location.file));
  const guard = fix.guard;
  const setup = guard ? 'afterEach(() => vi.unstubAllEnvs());\n\n' : '';
  const positiveRead = guard?.name === 'approvedReadPath' ?
    '\n  vi.stubEnv("AGENTGATE_ALLOWED_READ_ROOT", ".agentgate/regression");' +
    '\n  expect(policy.approvedReadPath(' + JSON.stringify(path) + ')).toBe(fileURLToPath(import.meta.url));' : '';
  const check = guard ?
    '\n  const policy = (await import("../policy.cjs")).default;' + guardAssertions[guard.name] + positiveRead : '';
  const expected = JSON.stringify(guard ? guard.binding + '(' : fix.assertion);
  const assertion = fix.jsonCheck ?
    '  const config = JSON.parse(source.replace(/^\\uFEFF/, ""));\n' +
      '  const policy = ' + JSON.stringify(fix.jsonCheck.path) + '.reduce((node, key) => node?.[key], config);\n' +
      '  expect(policy).toEqual(' + JSON.stringify(fix.jsonCheck.expected) + ');' :
    '  expect(source).toContain(' + expected + ');';
  const content = [
    "import { readFileSync } from 'node:fs';",
    "import { URL" + (positiveRead ? ', fileURLToPath' : '') + " } from 'node:url';",
    "import { " + (guard ? 'afterEach, expect, test, vi' : 'expect, test') + " } from 'vitest';",
    '',
    setup + 'test(' + JSON.stringify(finding.title) + ', ' + (guard ? 'async ' : '') + '() => {',
    '  const source = readFileSync(new URL(' + source + ", import.meta.url), 'utf8');",
    assertion + check,
    '});',
    '',
  ].join('\n');
  return { path, content };
}

function label(path: string): string {
  return /[\s"\\]/u.test(path) ? JSON.stringify(path) : path;
}

function gitDiff(path: string, before: string | undefined, after: string): string {
  const oldPath = label('a/' + path);
  const newPath = label('b/' + path);
  const lf = (text: string) => text.replace(/\r\n/g, '\n');
  const patch = structuredPatch(oldPath, newPath, lf(before ?? ''), lf(after), '', '', { context: 0 });
  const lines = ['diff --git ' + oldPath + ' ' + newPath];
  if (before === undefined) lines.push('new file mode 100644');
  lines.push('--- ' + (before === undefined ? '/dev/null' : oldPath), '+++ ' + newPath);
  for (const hunk of patch.hunks) {
    const oldStart = hunk.oldLines ? hunk.oldStart : hunk.oldStart - 1;
    const newStart = hunk.newLines ? hunk.newStart : hunk.newStart - 1;
    lines.push('@@ -' + oldStart + ',' + hunk.oldLines + ' +' + newStart + ',' + hunk.newLines + ' @@', ...hunk.lines);
  }
  return lines.join('\n') + '\n';
}

function redactDiff(diff: string, secrets: ReadonlySet<string>): string {
  const valid = [...secrets];
  if (!valid.length) return diff;
  const literals = new Set(valid.flatMap((secret) => secret.length < 8 ?
    [JSON.stringify(secret), "'" + secret + "'"] :
    [secret, JSON.stringify(secret).slice(1, -1), ...secret.split(/\r?\n/).filter((line) => line.length >= 8)]));
  const escaped = [...literals].sort((a, b) => b.length - a.length)
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(escaped.join('|'), 'g');
  let body = false;
  return diff.split('\n').map((line) => {
    if (line.startsWith('diff --git ')) body = false;
    if (line.startsWith('@@ ')) body = true;
    return body && /^[+-]/.test(line) ? line[0] + line.slice(1).replace(pattern, '[REDACTED]') : line;
  }).join('\n');
}

export interface Proposal {
  result: PatchResult;
  after: Snapshot;
  beforeWithTest: Snapshot;
  touchedFiles: string[];
  redacted: boolean;
}

export function proposePatch(snapshot: Snapshot, finding: Finding, auditId: string): Proposal {
  const { hits, sensitive } = analyze(snapshot);
  const hit = hits.find(({ finding: item }) => item.id === finding.id && item.ruleId === finding.ruleId &&
    item.location.file === finding.location.file && item.location.line === finding.location.line &&
    item.location.column === finding.location.column);
  if (!hit) throw new RequestError(409, 'Finding does not match the audited source snapshot.');
  const fix = hit.fix;
  if (!fix) throw new RequestError(422, 'This finding needs a manual fix. No safe automatic rewrite was recognized.');
  const file = hit.finding.location.file;
  const source = snapshot.files.get(file);
  if (source === undefined) throw new RequestError(409, 'Finding source file is no longer available.');

  const changes = new Map<string, string>();
  const edits = [...fix.edits];
  if (fix.guard) {
    edits.push(importGuard(file, source, fix.guard));
    for (const [path, content] of [[policyFile, policySource], ...(fix.guard.typed ? [[policyTypes, policyDeclarations]] : [])] as [string, string][]) {
      const existing = snapshot.files.get(path);
      if (existing === undefined) changes.set(path, content);
      else if (existing !== content) throw new RequestError(409, 'A generated policy path is already occupied.');
    }
  }
  const output = applyEdits(source, edits);
  changes.set(file, output);
  const regressionTestFile = regression(hit.finding, fix);
  if ([...sensitive].some((secret) => secret.length >= 8 && regressionTestFile.content.includes(secret))) {
    throw new RequestError(422, 'The proposed test would contain sensitive source data.');
  }
  if (snapshot.files.has(regressionTestFile.path)) throw new RequestError(409, 'The regression test path is already occupied.');
  changes.set(regressionTestFile.path, regressionTestFile.content);
  const after = snapshotFrom(new Map([...snapshot.files, ...changes]));
  const remaining = analyze(after).hits.filter(({ finding: item }) => item.ruleId === hit.finding.ruleId && item.location.file === file);
  const previous = hits.filter(({ finding: item }) => item.ruleId === hit.finding.ruleId && item.location.file === file);
  if (remaining.length >= previous.length) throw new RequestError(422, 'The proposed rewrite did not reduce the targeted finding.');
  const exactDiff = [...changes].map(([path, content]) => gitDiff(path, snapshot.files.get(path), content)).join('');
  const unifiedDiff = redactDiff(exactDiff, sensitive);
  return {
    result: {
      schemaVersion, auditId, findingId: hit.finding.id, unifiedDiff, regressionTestFile,
      verification: {
        before: { ...pending, complianceTranscript: [] },
        after: { ...pending, complianceTranscript: [] },
      },
    },
    after,
    beforeWithTest: snapshotFrom(new Map([...snapshot.files, [regressionTestFile.path, regressionTestFile.content]])),
    touchedFiles: [...changes.keys()],
    redacted: unifiedDiff !== exactDiff,
  };
}

/** Write an engine-created copy, verify it from disk, and clean it up before returning. */
export async function applyInIsolatedCopy(before: Snapshot, proposal: Proposal): Promise<Snapshot> {
  const temporary = await mkdtemp(join(tmpdir(), 'agentgate-'));
  try {
    const workspace = await realpath(temporary);
    for (const [file, content] of before.files) {
      if (!safePath(file)) throw new Error('Invalid source path.');
      const path = join(workspace, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content, { flag: 'wx', mode: 0o600 });
    }
    for (const file of proposal.touchedFiles) {
      if (!safePath(file)) throw new Error('Invalid patch path.');
      const path = join(workspace, file);
      const content = proposal.after.files.get(file);
      if (content === undefined) throw new Error('Patch content is missing.');
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content, { flag: before.files.has(file) ? 'w' : 'wx', mode: 0o600 });
    }
    const applied = await captureSnapshot(workspace);
    if (applied.revision !== proposal.after.revision) throw new Error('Isolated copy differs from the verified patch.');
    return applied;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
