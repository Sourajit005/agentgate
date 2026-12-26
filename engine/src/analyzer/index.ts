import { createHash } from 'node:crypto';
import type { Finding } from '../contracts.js';
import { policyFile, policySource, policyTypes } from '../policy-source.js';
import { ordinal, RequestError, type Snapshot } from '../snapshot.js';
import { inspectJson, inspectTextConfig } from './manifest.js';
import { mockSecrets, rules } from './rules.js';
import { inspectSource } from './source.js';
import type { Detection, Hit } from './types.js';

function location(file: string, text: string, offset: number): Finding['location'] {
  const lines = text.slice(0, offset).split(/\r\n|[\n\r\u2028\u2029]/u);
  return { file, line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
}

export function analyze(snapshot: Snapshot): { hits: Hit[]; sensitive: ReadonlySet<string> } {
  const hits: Hit[] = [];
  const sensitive = new Set<string>();
  const knownPolicy = snapshot.files.get(policyFile) === policySource;
  for (const [file, source] of snapshot.files) {
    if (file === policyFile || file === policyTypes || /^\.agentgate\/regression\/[a-z0-9.-]+\.test\.mjs$/.test(file) ||
        /(?:^|\/)(?:package-lock|npm-shrinkwrap)\.json$/i.test(file)) continue;
    let detections: Detection[] = [];
    try {
      if (/\.json$/i.test(file)) detections = inspectJson(file, source);
      else if (/\.[cm]?[jt]sx?$/i.test(file)) detections = inspectSource(file, source, knownPolicy);
      else if (/(?:^|\/)\.env(?:\.|$)|\.(?:ya?ml|toml|ini|conf)$/i.test(file)) detections = inspectTextConfig(source);
    } catch {
      throw new RequestError(422, 'A candidate source or configuration file could not be parsed safely.');
    }
    for (const detection of detections) {
      const { ruleId, offset, observed, fix, secretLiterals } = detection;
      if (secretLiterals && !mockSecrets.has(secretLiterals[0] ?? '')) {
        for (const literal of secretLiterals) if (literal) sensitive.add(literal);
      }
      const { owaspAgenticId, severity, title, description, expected } = rules[ruleId];
      const id = ruleId + '.' + createHash('sha256').update(JSON.stringify([file, offset, ruleId])).digest('hex').slice(0, 24);
      hits.push({
        finding: {
          id, ruleId, owaspAgenticId, severity, title, description, location: location(file, source, offset),
          complianceTranscript: [{ checkId: ruleId, source: 'static', outcome: 'failed', expected, observed }],
        },
        ...(fix ? { fix } : {}),
      });
      if (hits.length > 2_000) throw new RequestError(422, 'Target exceeds the maximum number of findings.');
    }
  }
  hits.sort((a, b) => ordinal(a.finding.location.file, b.finding.location.file) ||
    a.finding.location.line - b.finding.location.line || a.finding.location.column - b.finding.location.column ||
    ordinal(a.finding.ruleId, b.finding.ruleId) || ordinal(a.finding.id, b.finding.id));
  return { hits, sensitive };
}
