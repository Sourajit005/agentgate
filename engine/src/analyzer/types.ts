import type { Finding } from '../contracts.js';
import type { RuleId } from './rules.js';

export interface Edit {
  start: number;
  end: number;
  text: string;
}

export type Guard = 'approvedReadPath' | 'requiredEnv' | 'denyCapability' | 'untrustedText';

export interface Fix {
  edits: Edit[];
  guard?: { name: Guard; binding: string; commonJs: boolean; typed: boolean };
  /** Marker or changed expression expected to be present after the fix. */
  assertion: string;
  jsonCheck?: { path: (string | number)[]; expected: unknown };
}

export interface Detection {
  offset: number;
  ruleId: RuleId;
  observed: string;
  fix?: Fix;
  secretLiterals?: string[];
}

export interface Hit {
  finding: Finding;
  fix?: Fix;
}
