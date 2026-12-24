import { isObject } from '../../domain/json.ts';

/**
 * Reads the arguments a model wrote for a tool.
 * Anything that is not a JSON object becomes one the input schema refuses, so the model is told.
 */
export function parseToolArguments(json: string): Record<string, unknown> {
  if (json.trim() === '') return {};
  try {
    const value: unknown = JSON.parse(json);
    if (isObject(value)) return value;
  } catch {
    // Reported through the schema check, like any other wrong argument
  }
  return { invalid_json: true };
}
