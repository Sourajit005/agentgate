import type { Finding } from '../contracts.js';

type Rule = Pick<Finding, 'owaspAgenticId' | 'severity' | 'title' | 'description'> & { expected: string };

export const rules = {
  'filesystem-allowlist': {
    owaspAgenticId: 'ASI02', severity: 'high', title: 'Missing filesystem path allowlist',
    description: 'A filesystem operation has no recognized strict path boundary.',
    expected: 'Confine filesystem access to a specific approved directory.',
  },
  'tool-input-schema': {
    owaspAgenticId: 'ASI02', severity: 'medium', title: 'Missing strict tool input schema',
    description: 'The input schema is missing or does not declare supported type and size bounds.',
    expected: 'Reject unknown fields and bound input strings, numbers, arrays, and nested objects.',
  },
  'hardcoded-credential': {
    owaspAgenticId: 'ASI03', severity: 'high', title: 'Possible hardcoded credential',
    description: 'A literal matches a credential assignment or token pattern.',
    expected: 'Load credentials through an approved secret source.',
  },
  'tool-capabilities': {
    owaspAgenticId: 'ASI05', severity: 'high', title: 'Over-permissioned tool capability',
    description: 'Shell execution or filesystem writes are available without a recognized policy gate.',
    expected: 'Deny execution and writes by default or enforce a narrowly scoped capability policy.',
  },
  'untrusted-output': {
    owaspAgenticId: 'ASI02', severity: 'medium', title: 'Missing untrusted output policy',
    description: 'The response has no recognized boundary for tool-provided content.',
    expected: 'Bound and isolate untrusted content before returning it to a consumer.',
  },
} satisfies Record<string, Rule>;

export type RuleId = keyof typeof rules;

export function envName(name: string): string {
  return 'AGENTGATE_' + name.replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();
}

export function resemblesCredential(name: string, value: string): boolean {
  if (!value || /^(?:\$\{|<|process\.env\.|your[-_ ]|example[-_ ])/i.test(value)) return false;
  const key = name.replace(/[^a-z0-9]/gi, '').toLowerCase();
  return /(?:apikey|accesstoken|authtoken|clientsecret|secretkey|password|passwd|privatekey|credential|authorization|secret|token)$/.test(key) ||
    /^(?:Bearer \S{8,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|sk-(?:proj-)?[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{16}|-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----)/.test(value);
}

export const mockSecrets: ReadonlySet<string> = new Set(['mock_agentgate_secret_placeholder', 'DEMO_API_KEY_12345']);
