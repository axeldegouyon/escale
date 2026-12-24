export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };
export type JsonSchema = { [key: string]: Json };

/** Tells whether a value is a plain JSON object. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Serializes a value with sorted keys, so equal values give equal text.
 * Used for hashes: key order must not change the result.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (isObject(value)) {
    const entries = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Splits a JSON Pointer into its unescaped segments. */
export function pointerSegments(pointer: string): string[] {
  if (pointer === '' || pointer === '/') return [];
  return pointer
    .replace(/^\//, '')
    .split('/')
    .map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'));
}

/**
 * Lists the values a JSON Pointer reaches. The segment `*` goes through every array item.
 * A path that does not exist gives `undefined`, so a caller can tell it from a value.
 */
export function valuesAt(value: unknown, pointer: string): unknown[] {
  let current: unknown[] = [value];
  for (const segment of pointerSegments(pointer)) {
    current = current.flatMap((item) => {
      if (Array.isArray(item)) {
        return segment === '*' ? item : [item[Number(segment)] as unknown];
      }
      if (isObject(item) && !FORBIDDEN_KEYS.has(segment) && Object.hasOwn(item, segment)) {
        return [item[segment]];
      }
      return [undefined];
    });
  }
  return current;
}

/** Copies only the parts of a value that the JSON Pointers name; `*` goes through arrays. */
export function pickPointers(value: unknown, pointers: readonly string[]): unknown {
  return pickPaths(
    value,
    pointers.map((pointer) => pointerSegments(pointer)),
  );
}

/** Keeps the branches of a value that at least one path goes through. */
function pickPaths(value: unknown, paths: string[][]): unknown {
  if (paths.some((path) => path.length === 0)) return value;
  if (Array.isArray(value)) {
    const inside = paths.filter((path) => path[0] === '*').map((path) => path.slice(1));
    return inside.length === 0 ? [] : value.map((item) => pickPaths(item, inside));
  }
  if (!isObject(value)) return undefined;
  const result: Record<string, unknown> = {};
  for (const key of new Set(paths.map((path) => path[0]!))) {
    if (FORBIDDEN_KEYS.has(key) || !Object.hasOwn(value, key)) continue;
    const picked = pickPaths(
      value[key],
      paths.filter((path) => path[0] === key).map((path) => path.slice(1)),
    );
    if (picked !== undefined) result[key] = picked;
  }
  return result;
}
