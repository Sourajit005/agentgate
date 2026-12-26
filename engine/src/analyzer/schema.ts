export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function strictPaths(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 32 && value.every((path: unknown) =>
    typeof path === 'string' && path.length <= 200 &&
    path.split('/').every((part) => part !== '.' && part !== '..' && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part)));
}

export function tightenSchema(value: unknown, depth = 0): Record<string, unknown> | undefined {
  if (depth > 12 || !isRecord(value) || ['$ref', 'anyOf', 'oneOf', 'allOf', 'not', 'if', 'patternProperties',
    'unevaluatedProperties', 'prefixItems'].some((key) => key in value)) return undefined;
  const result = { ...value };
  switch (value.type) {
    case 'object': {
      const properties = value.properties ?? {};
      if (!isRecord(properties)) return undefined;
      const fields: [string, unknown][] = [];
      for (const [key, field] of Object.entries(properties)) {
        const tightened = tightenSchema(field, depth + 1);
        if (!tightened) return undefined;
        fields.push([key, tightened]);
      }
      if ('required' in value && (!Array.isArray(value.required) ||
          value.required.some((key: unknown) => typeof key !== 'string' || !Object.hasOwn(properties, key)))) return undefined;
      result.properties = Object.fromEntries(fields);
      result.additionalProperties = false;
      return result;
    }
    case 'string': {
      if (!boundedInteger(value.minLength ?? 0, Number.MAX_SAFE_INTEGER)) return undefined;
      const min = typeof value.minLength === 'number' ? value.minLength : 0;
      const max = typeof value.maxLength === 'number' ? value.maxLength : 4_096;
      if (!boundedInteger(max, 65_536) || min > max) return undefined;
      result.maxLength = max;
      return result;
    }
    case 'integer':
    case 'number': {
      const min = typeof value.minimum === 'number' ? value.minimum : -1_000_000;
      const max = typeof value.maximum === 'number' ? value.maximum : 1_000_000;
      if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) return undefined;
      result.minimum = min;
      result.maximum = max;
      return result;
    }
    case 'array': {
      const items = tightenSchema(value.items, depth + 1);
      const min = value.minItems ?? 0;
      const max = value.maxItems ?? 100;
      if (!items || !boundedInteger(min, 1_024) || !boundedInteger(max, 1_024) || min > max) return undefined;
      result.items = items;
      result.maxItems = max;
      return result;
    }
    case 'boolean':
    case 'null':
      return result;
    default:
      return undefined;
  }
}

function boundedInteger(value: unknown, limit: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= limit;
}

export function strictSchema(value: unknown): boolean {
  if (!isRecord(value) || value.type !== 'object') return false;
  const tightened = tightenSchema(value);
  return tightened !== undefined && JSON.stringify(value) === JSON.stringify(tightened);
}

export const emptyStrictSchema = { type: 'object', properties: {}, additionalProperties: false };
