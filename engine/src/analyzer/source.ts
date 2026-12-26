import { dirname, posix } from 'node:path';
import ts from 'typescript';
import { policyFile } from '../policy-source.js';
import { property, propertyName, safeBindingName, walk } from './ast.js';
import { envName, resemblesCredential } from './rules.js';
import type { Detection, Fix, Guard } from './types.js';

const readMethods = new Set(['readFile', 'readFileSync', 'readdir', 'readdirSync', 'stat', 'statSync',
  'lstat', 'lstatSync', 'createReadStream', 'access', 'accessSync', 'realpath', 'realpathSync', 'open', 'openSync']);
const writeMethods = new Set(['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'createWriteStream',
  'mkdir', 'mkdirSync', 'rm', 'rmSync', 'unlink', 'unlinkSync', 'rename', 'renameSync', 'copyFile', 'copyFileSync',
  'chmod', 'chmodSync', 'truncate', 'truncateSync', 'symlink', 'symlinkSync', 'link', 'linkSync']);
const shellMethods = new Set(['exec', 'execSync', 'spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork']);

interface Binding {
  module: string;
  member?: string;
}

function member(node: ts.Expression): { owner: ts.Expression; key: string } | undefined {
  if (ts.isPropertyAccessExpression(node)) return { owner: node.expression, key: node.name.text };
  if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) {
    return { owner: node.expression, key: node.argumentExpression.text };
  }
  return undefined;
}

function requireModule(node: ts.Expression): Binding | undefined {
  const access = member(node);
  if (access) {
    const owner = requireModule(access.owner);
    if (owner && !owner.member) return { ...owner, member: access.key };
  }
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
    const arg = node.arguments[0];
    if (arg && ts.isStringLiteral(arg) && node.arguments.length === 1) return { module: arg.text };
  }
  return undefined;
}

function imported(file: ts.SourceFile): Map<string, Binding> {
  const result = new Map<string, Binding>();
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const module = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      if (clause?.name) result.set(clause.name.text, { module });
      const names = clause?.namedBindings;
      if (names && ts.isNamespaceImport(names)) result.set(names.name.text, { module });
      if (names && ts.isNamedImports(names)) {
        for (const name of names.elements) {
          result.set(name.name.text, { module, member: (name.propertyName ?? name.name).text });
        }
      }
    }
    if (ts.isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        const binding = initializer && requireModule(initializer);
        if (!binding) continue;
        if (ts.isIdentifier(name)) result.set(name.text, binding);
        if (!binding.member && ts.isObjectBindingPattern(name)) {
          for (const element of name.elements) {
            if (ts.isIdentifier(element.name)) {
              const member = propertyName(element.propertyName ?? element.name);
              if (member) result.set(element.name.text, { module: binding.module, member });
            }
          }
        }
      }
    }
  }
  return result;
}

function bindingFor(node: ts.Expression, imports: Map<string, Binding>): Binding | undefined {
  if (ts.isIdentifier(node)) return imports.get(node.text);
  const access = member(node);
  if (access) {
    const parent = bindingFor(access.owner, imports);
    if (parent && !parent.member) return { ...parent, member: access.key };
    if (parent?.module.replace(/^node:/, '') === 'fs' && parent.member === 'promises') {
      return { module: 'fs/promises', member: access.key };
    }
  }
  return requireModule(node);
}

function rewrite(node: ts.Node, text: string): Fix {
  return { edits: [{ start: node.getStart(), end: node.getEnd(), text }], assertion: text };
}

function guarded(node: ts.Expression, name: Guard, options: {
  file: ts.SourceFile; commonJs: boolean; argument: string;
}): Fix {
  const binding = safeBindingName(options.file, 'agentgate' + name.charAt(0).toUpperCase() + name.slice(1));
  return {
    ...rewrite(node, binding + '(' + options.argument + ')'),
    guard: { name, binding, commonJs: options.commonJs, typed: /\.[cm]?tsx?$/i.test(options.file.fileName) },
  };
}

function zodCall(node: ts.Expression): { method: string; args: ts.NodeArray<ts.Expression>; target: ts.Expression } | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  return { method: node.expression.name.text, args: node.arguments, target: node.expression.expression };
}

function boundedShape(shape: ts.ObjectLiteralExpression, zod: string, depth = 0): string | undefined {
  if (depth > 12) return undefined;
  const parts: string[] = [];
  for (const field of shape.properties) {
    if (!ts.isPropertyAssignment(field) || propertyName(field.name) === undefined) return undefined;
    const bounded = boundedZod(field.initializer, zod, depth + 1);
    if (bounded === undefined) return undefined;
    parts.push(field.name.getText() + ': ' + bounded);
  }
  return parts.length ? '{ ' + parts.join(', ') + ' }' : '{}';
}

function numericLiteral(node: ts.Expression | undefined): number | undefined {
  if (node && (ts.isNumericLiteral(node) || ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand))) {
    return Number(node.getText());
  }
  return undefined;
}

function boundedZod(node: ts.Expression, zod: string, depth: number): string | undefined {
  const steps: NonNullable<ReturnType<typeof zodCall>>[] = [];
  let current = node;
  for (let call = zodCall(current); call; call = zodCall(current)) {
    steps.unshift(call);
    current = call.target;
  }
  const [base, ...chain] = steps;
  if (!base || !ts.isIdentifier(current) || current.text !== zod) return undefined;
  if (base.method === 'object' || base.method === 'strictObject') {
    const shape = base.args[0];
    if (!shape || !ts.isObjectLiteralExpression(shape) || base.args.length !== 1 ||
        chain.some(({ method, args }) => !['strict', 'optional', 'nullable'].includes(method) || args.length)) return undefined;
    const text = boundedShape(shape, zod, depth);
    if (text === undefined) return undefined;
    const modifiers = chain.filter(({ method }) => method !== 'strict').map(({ method }) => '.' + method + '()').join('');
    return zod + '.object(' + text + ').strict()' + modifiers;
  }
  if (!['string', 'number', 'boolean'].includes(base.method) || base.args.length ||
      chain.some(({ method, args }) => ['optional', 'nullable', 'int', 'finite'].includes(method) ? args.length :
        !['min', 'max'].includes(method) || args.length !== 1 || !Number.isFinite(numericLiteral(args[0])))) return undefined;
  const numeric = chain.filter(({ method }) => method === 'min' || method === 'max');
  if (base.method === 'boolean' && numeric.length) return undefined;
  const lower = numeric.filter(({ method }) => method === 'min').map(({ args }) => numericLiteral(args[0]) ?? 0);
  const upper = numeric.filter(({ method }) => method === 'max').map(({ args }) => numericLiteral(args[0]) ?? 0);
  const min = lower.length ? Math.max(...lower) : undefined;
  const max = upper.length ? Math.min(...upper) : undefined;
  if (min !== undefined && max !== undefined && min > max) return undefined;
  const lengthLimit = 4_096;
  if (base.method === 'string' && (min !== undefined && (!Number.isInteger(min) || min < 0 || min > lengthLimit) ||
      max !== undefined && (!Number.isInteger(max) || max < 0 || max > 65_536))) return undefined;
  const suffix = base.method === 'string' && max === undefined ? '.max(4096)' :
    base.method === 'number' ? (min === undefined ? '.min(-1000000)' : '') + (max === undefined ? '.max(1000000)' : '') : '';
  if (base.method === 'number' && (min !== undefined && max === undefined && min > 1_000_000 ||
      max !== undefined && min === undefined && max < -1_000_000)) return undefined;
  let endedBounds = false;
  let methods = '';
  for (const { method, args } of chain) {
    if (method === 'optional' || method === 'nullable') {
      if (!endedBounds) methods += suffix;
      endedBounds = true;
    } else if (endedBounds) {
      return undefined;
    }
    methods += '.' + method + '(' + (args[0]?.getText() ?? '') + ')';
  }
  return zod + '.' + base.method + '()' + methods + (endedBounds ? '' : suffix);
}

function inspectTool(node: ts.CallExpression, zod: string | undefined): Detection | undefined {
  const method = member(node.expression)?.key;
  const [name, config] = node.arguments;
  if (!name || !ts.isStringLiteral(name) || (method !== 'registerTool' && method !== 'tool')) return undefined;
  const options = config && ts.isObjectLiteralExpression(config) ? config : undefined;
  const schema = method === 'registerTool' && options ? property(options, 'inputSchema')?.initializer : undefined;
  let fix: Fix | undefined;
  if (schema && zod) {
    const normalized = ts.isObjectLiteralExpression(schema) ?
      (() => { const shape = boundedShape(schema, zod); return shape && zod + '.object(' + shape + ').strict()'; })() :
      boundedZod(schema, zod, 0);
    // Compare AST tokens without relying on whitespace or comments in the original.
    const strict = normalized && tokens(normalized) === tokens(schema.getText());
    if (strict && !ts.isObjectLiteralExpression(schema) &&
        (tokens(normalized).startsWith(zod + '.object('))) return undefined;
    if (normalized && normalized.startsWith(zod + '.object(') && !/\.(?:optional|nullable)\(\)$/.test(normalized)) {
      fix = rewrite(schema, normalized);
    }
  }
  if (!schema && options && method === 'registerTool' && zod &&
      !options.properties.some((entry) => !ts.isPropertyAssignment(entry) || propertyName(entry.name) === undefined)) {
    const position = options.getStart() + 1;
    const assertion = 'inputSchema: ' + zod + '.object({}).strict()';
    const handler = node.arguments[2];
    // Do not infer arguments for a callback that declares them.
    if (handler && (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) && handler.parameters.length === 0) {
      fix = { edits: [{ start: position, end: position, text: assertion + (options.properties.length ? ', ' : '') }], assertion };
    }
  }
  return {
    ruleId: 'tool-input-schema', offset: (schema ?? name).getStart(),
    observed: 'The MCP tool registration does not expose a recognized bounded input schema.',
    ...(fix ? { fix } : {}),
  };
}

function tokens(source: string): string {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, source);
  const pieces: string[] = [];
  while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) pieces.push(scanner.getTokenText());
  return pieces.join('');
}

export function inspectSource(path: string, source: string, knownPolicy: boolean): Detection[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  if ('parseDiagnostics' in file && Array.isArray(file.parseDiagnostics) && file.parseDiagnostics.length) {
    throw new Error('Target contains malformed JavaScript or TypeScript source.');
  }
  const bindings = imported(file);
  const zod = [...bindings].find(([, binding]) => binding.module === 'zod' &&
    (binding.member === 'z' || binding.member === undefined))?.[0];
  const commonJs = /\.(?:cjs|cts)$/i.test(path) || (!/\.(?:mjs|mts)$/i.test(path) && !ts.isExternalModule(file));
  const gate = (node: ts.Expression | undefined, guard: Guard): boolean => {
    if (!knownPolicy || !node || !ts.isCallExpression(node)) return false;
    const binding = bindingFor(node.expression, bindings);
    return binding?.member === guard && binding.module.startsWith('.') &&
      posix.normalize(posix.join(dirname(path).replaceAll('\\', '/'), binding.module)) === policyFile;
  };
  const detected: Detection[] = [];
  walk(file, (node) => {
    if (ts.isCallExpression(node)) {
      const binding = bindingFor(node.expression, bindings);
      const arg = node.arguments[0];
      if (binding?.member) {
        const name = binding.member;
        const module = binding.module.replace(/^node:/, '');
        const fs = module === 'fs' || module === 'fs/promises';
        const writes = fs && (writeMethods.has(name) || name === 'open' || name === 'openSync');
        const shell = module === 'child_process' && shellMethods.has(name);
        if (arg && fs && readMethods.has(name) && !writes && !gate(arg, 'approvedReadPath')) {
          const patchable = name === 'readFile' || name === 'readFileSync';
          detected.push({
            ruleId: 'filesystem-allowlist', offset: arg.getStart(),
            observed: 'A filesystem read does not pass through a recognized path boundary.',
            ...(patchable && !ts.isSpreadElement(arg) ?
              { fix: guarded(arg, 'approvedReadPath', { file, commonJs, argument: arg.getText() }) } : {}),
          });
        }
        if (arg && (shell || writes) && !gate(arg, 'denyCapability')) {
          detected.push({
            ruleId: 'tool-capabilities', offset: node.getStart(),
            observed: 'A subprocess or write operation is available without a recognized deny guard.',
            ...(!ts.isSpreadElement(arg) ? { fix: guarded(arg, 'denyCapability', { file, commonJs, argument: '' }) } : {}),
          });
        }
      }
      const tool = inspectTool(node, zod);
      if (tool) detected.push(tool);
    }
    if (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) {
      const { name, initializer } = node;
      const key = propertyName(name) ?? '';
      if (initializer && ts.isStringLiteralLike(initializer) && resemblesCredential(key, initializer.text)) {
        detected.push({
          ruleId: 'hardcoded-credential', offset: initializer.getStart(),
          observed: 'A credential-shaped literal was found. Its value was withheld.',
          secretLiterals: [initializer.text, initializer.getText()],
          ...(ts.isVariableDeclaration(node) && node.type ? {} :
            { fix: guarded(initializer, 'requiredEnv', { file, commonJs, argument: JSON.stringify(envName(key || 'TOKEN')) }) }),
        });
      }
    }
    if (ts.isStringLiteralLike(node) && !ts.isVariableDeclaration(node.parent) && !ts.isPropertyAssignment(node.parent) &&
        resemblesCredential('', node.text)) {
      detected.push({
        ruleId: 'hardcoded-credential', offset: node.getStart(),
        observed: 'A credential-shaped literal was found. Its value was withheld.',
        secretLiterals: [node.text, node.getText()],
      });
    }
    if (ts.isObjectLiteralExpression(node) && ts.isArrayLiteralExpression(node.parent) &&
        ts.isPropertyAssignment(node.parent.parent) && propertyName(node.parent.parent.name) === 'content') {
      const type = property(node, 'type')?.initializer;
      const shorthand = node.properties.find((entry): entry is ts.ShorthandPropertyAssignment =>
        ts.isShorthandPropertyAssignment(entry) && entry.name.text === 'text');
      const text = property(node, 'text')?.initializer ?? shorthand?.name;
      if (type && ts.isStringLiteral(type) && type.text === 'text' && text &&
          !ts.isStringLiteralLike(text) && !gate(text, 'untrustedText')) {
        detected.push({
          ruleId: 'untrusted-output', offset: text.getStart(),
          observed: 'Dynamic MCP text is returned without recognized isolation or bounding.',
          fix: outputFix(text, shorthand !== undefined, file, commonJs),
        });
      }
    }
  });
  return detected;
}

function outputFix(text: ts.Expression, shorthand: boolean, file: ts.SourceFile, commonJs: boolean): Fix {
  const fix = guarded(text, 'untrustedText', { file, commonJs, argument: text.getText() });
  if (!shorthand) return fix;
  return { ...fix, edits: fix.edits.map((edit) => ({ ...edit, text: 'text: ' + edit.text })) };
}
