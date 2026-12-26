import ts from 'typescript';

export function propertyName(name: ts.PropertyName | ts.BindingName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) ? name.text : undefined;
}

export function property(object: ts.ObjectLiteralExpression, key: string): ts.PropertyAssignment | undefined {
  return object.properties.find((entry): entry is ts.PropertyAssignment =>
    ts.isPropertyAssignment(entry) && propertyName(entry.name) === key);
}

export function walk(root: ts.Node, visit: (node: ts.Node) => void): void {
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!node) break;
    visit(node);
    const children: ts.Node[] = [];
    node.forEachChild((child) => { children.push(child); });
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child) pending.push(child);
    }
  }
}

export function objectValue(node: ts.Expression): Record<string, unknown> | undefined {
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  try {
    return JSON.parse(node.getText()) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export function safeBindingName(file: ts.SourceFile, base: string): string {
  const used = new Set<string>();
  walk(file, (node) => {
    if (ts.isIdentifier(node)) used.add(node.text);
  });
  let name = base;
  let suffix = 2;
  while (used.has(name)) name = base + suffix++;
  return name;
}
