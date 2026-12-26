import { basename } from 'node:path';
import ts from 'typescript';
import { property, propertyName, walk } from './ast.js';
import { envName, resemblesCredential } from './rules.js';
import { emptyStrictSchema, isRecord, strictPaths, strictSchema, tightenSchema } from './schema.js';
import type { Detection, Fix } from './types.js';

function replace(node: ts.Node, value: unknown, path: (string | number)[]): Fix {
  const text = JSON.stringify(value);
  return {
    edits: [{ start: node.getStart(), end: node.getEnd(), text }],
    assertion: text,
    jsonCheck: { path, expected: value },
  };
}

function set(object: ts.ObjectLiteralExpression, key: string, value: unknown, prefix: (string | number)[]): Fix {
  const path = [...prefix, key];
  const existing = property(object, key);
  if (existing) return replace(existing.initializer, value, path);
  const text = JSON.stringify(key) + ': ' + JSON.stringify(value);
  const last = object.properties.at(-1);
  const start = last?.getEnd() ?? object.getStart() + 1;
  return {
    edits: [{ start, end: start, text: (last ? ', ' : '') + text }], assertion: text,
    jsonCheck: { path, expected: value },
  };
}

function manifestTool(tool: ts.ObjectLiteralExpression, value: Record<string, unknown>, index: number): Detection[] {
  const result: Detection[] = [];
  const location = ['tools', index];
  const capabilities = isRecord(value.capabilities) ? value.capabilities : {};
  const policy = isRecord(value.policy) ? value.policy : {};
  const path = property(tool, 'policy') ?? property(tool, 'capabilities') ?? tool;
  if ((capabilities.read === true || capabilities.write === true || capabilities.filesystem === true) &&
      policy.filesystem !== 'deny' && !strictPaths(policy.allowedPaths)) {
    result.push({
      ruleId: 'filesystem-allowlist', offset: path.getStart(),
      observed: 'Filesystem capability lacks a scoped allowedPaths policy.',
      fix: set(tool, 'policy', { ...policy, filesystem: 'deny' }, location),
    });
  }
  const dangerous = ['shell', 'write'].filter((capability) => {
    if (capabilities[capability] !== true) return false;
    if (capability === 'write') return policy.filesystem !== 'deny' && !strictPaths(policy.allowedWritePaths);
    return policy.shell !== 'deny'; // Shell declarations fail closed unless explicitly disabled.
  });
  if (dangerous.length) {
    const restricted = { ...capabilities };
    for (const capability of dangerous) restricted[capability] = false;
    result.push({
      ruleId: 'tool-capabilities', offset: (property(tool, 'capabilities') ?? tool).getStart(),
      observed: 'Shell or write capability is declared without a narrow deny or allowlist policy.',
      fix: set(tool, 'capabilities', restricted, location),
    });
  }
  const input = property(tool, 'inputSchema');
  if (!strictSchema(value.inputSchema)) {
    const tightened = input ? tightenSchema(value.inputSchema) : emptyStrictSchema;
    result.push({
      ruleId: 'tool-input-schema', offset: (input ?? tool).getStart(),
      observed: 'Input schema is missing, unsupported, or does not bound accepted fields.',
      ...(tightened?.type === 'object' ? { fix: set(tool, 'inputSchema', tightened, location) } : {}),
    });
  }
  const output = isRecord(value.outputPolicy) ? value.outputPolicy : {};
  if (output.untrustedInput !== 'isolate' || output.sanitize !== 'text') {
    result.push({
      ruleId: 'untrusted-output', offset: (property(tool, 'outputPolicy') ?? tool).getStart(),
      observed: 'Tool has no declared isolation and text sanitization policy.',
      fix: set(tool, 'outputPolicy', { ...output, untrustedInput: 'isolate', sanitize: 'text' }, location),
    });
  }
  return result;
}

export function inspectJson(path: string, source: string): Detection[] {
  // JSON AST supplies precise anchors. Strict JSON parsing prevents treating JS as config.
  let value: unknown;
  try {
    value = JSON.parse(source.replace(/^\uFEFF/, '')) as unknown;
  } catch {
    if (/^(?:\.?mcp(?:-manifest)?|server|manifest)\.json$|\.schema\.json$/i.test(basename(path))) {
      throw new Error('Target contains a malformed MCP manifest or schema.');
    }
    return [];
  }
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSON);
  const statement = file.statements[0];
  if (!statement || !ts.isExpressionStatement(statement) || !ts.isObjectLiteralExpression(statement.expression)) return [];
  const root = statement.expression;
  const detected: Detection[] = [];
  const manifest = /^(?:\.?mcp(?:-manifest)?|server|manifest)\.json$/i.test(basename(path));
  const credentials = manifest && property(root, 'credentials')?.initializer;
  walk(root, (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const keys = new Set<string>();
      for (const entry of node.properties) {
        if (!ts.isPropertyAssignment(entry)) continue;
        const key = propertyName(entry.name);
        if (key !== undefined && keys.has(key)) throw new Error('Target contains duplicate JSON configuration keys.');
        if (key !== undefined) keys.add(key);
      }
    }
    if (!ts.isPropertyAssignment(node) || !ts.isStringLiteral(node.initializer)) return;
    const key = propertyName(node.name) ?? '';
    const literal = node.initializer;
    if (!resemblesCredential(key, literal.text)) return;
    detected.push({
      ruleId: 'hardcoded-credential', offset: literal.getStart(),
      observed: 'A credential-shaped configuration value was found. Its value was withheld.',
      secretLiterals: [literal.text, literal.getText()],
      ...(node.parent === credentials ? { fix: replace(literal, { env: envName(key) }, ['credentials', key]) } : {}),
    });
  });
  if (manifest && isRecord(value) && Array.isArray(value.tools)) {
    const tools = property(root, 'tools')?.initializer;
    if (tools && ts.isArrayLiteralExpression(tools)) {
      for (const [index, tool] of tools.elements.entries()) {
        const entry: unknown = value.tools[index];
        if (ts.isObjectLiteralExpression(tool) && isRecord(entry)) detected.push(...manifestTool(tool, entry, index));
      }
    }
  }
  if (/\.schema\.json$/i.test(path) && !strictSchema(value)) {
    const tightened = tightenSchema(value);
    detected.push({
      ruleId: 'tool-input-schema', offset: root.getStart(),
      observed: 'Standalone input schema is unsupported or does not bound accepted fields.',
      ...(tightened?.type === 'object' ? { fix: replace(root, tightened, []) } : {}),
    });
  }
  return detected;
}

export function inspectTextConfig(source: string): Detection[] {
  const detected: Detection[] = [];
  const assignments = /^[ \t]*(?:export[ \t]+)?([A-Za-z][A-Za-z0-9_.-]*)[ \t]*[:=][ \t]*(["']?)([^#\r\n]*?)\2[ \t]*(?:#.*)?$/gm;
  for (const match of source.matchAll(assignments)) {
    const [, key, , value] = match;
    if (key && value && resemblesCredential(key, value)) {
      detected.push({
        ruleId: 'hardcoded-credential', offset: match.index,
        observed: 'A credential-shaped configuration assignment was found. Its value was withheld.',
        secretLiterals: [value],
      });
    }
  }
  return detected;
}
