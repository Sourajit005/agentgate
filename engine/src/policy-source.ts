export const policyFile = '.agentgate/policy.cjs';
export const policyTypes = '.agentgate/policy.d.cts';

export const policySource = String.raw`
'use strict';

const { realpathSync, statSync } = require('node:fs');
const { isAbsolute, relative, resolve, sep } = require('node:path');

function isWithin(root, candidate) {
  const local = relative(root, candidate);
  return local === '' || (!isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep));
}

function approvedReadPath(value) {
  const scope = process.env.AGENTGATE_ALLOWED_READ_ROOT;
  if (typeof value !== 'string' || !value || !scope || isAbsolute(value) || isAbsolute(scope)) {
    throw new Error('File read is outside the configured policy.');
  }
  const workspace = realpathSync(process.cwd());
  try {
    const root = realpathSync(resolve(workspace, scope));
    if (root === workspace || !isWithin(workspace, root)) throw new Error();
    const candidate = realpathSync(resolve(workspace, value));
    if (!isWithin(root, candidate) || !statSync(candidate).isFile()) throw new Error();
    return candidate;
  } catch {
    throw new Error('File read is outside the configured policy.');
  }
}

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error('A required credential environment variable is unset.');
  return value;
}

function denyCapability() {
  throw new Error('This capability is disabled by policy.');
}

function untrustedText(value) {
  if (typeof value !== 'string') throw new TypeError('Expected a text response.');
  const bounded = value.slice(0, 4096).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
  return '[Untrusted tool output]\n' + bounded;
}

exports.approvedReadPath = approvedReadPath;
exports.requiredEnv = requiredEnv;
exports.denyCapability = denyCapability;
exports.untrustedText = untrustedText;
`.trimStart();

export const policyDeclarations = `
export function approvedReadPath(value: unknown): string;
export function requiredEnv(name: string): string;
export function denyCapability(): never;
export function untrustedText(value: unknown): string;
`.trimStart();
