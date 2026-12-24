import { createHash } from 'node:crypto';
import type { ErrorObject, ValidateFunction } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { canonicalJson, type JsonSchema } from '../../domain/json.ts';

// The package is CommonJS: its default export sits one level deeper for TypeScript
const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => void;
const MAX_CACHED = 500;

/** Compiles the schemas of the tools once, and checks values against them. */
export class JsonSchemas {
  #ajv = JsonSchemas.#create();
  readonly #compiled = new Map<string, ValidateFunction>();

  static #create(): Ajv2020 {
    const ajv = new Ajv2020({ strict: false, allErrors: false, validateFormats: true });
    addFormats(ajv);
    return ajv;
  }

  /** Says why a value is not a usable schema, or `null` when it is one. */
  problemOf(schema: JsonSchema): string | null {
    if (/"\$ref"|"\$dynamicRef"/.test(JSON.stringify(schema))) return 'references are not allowed';
    try {
      this.#compile(schema);
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  }

  /** Lists what is wrong with a value, in words a model can act on. An empty list means it fits. */
  problems(schema: JsonSchema, value: unknown): string[] {
    const validate = this.#compile(schema);
    return validate(value) ? [] : (validate.errors ?? []).map(describe);
  }

  #compile(schema: JsonSchema): ValidateFunction {
    const key = createHash('sha256').update(canonicalJson(schema)).digest('base64');
    const known = this.#compiled.get(key);
    if (known) return known;
    if (this.#compiled.size >= MAX_CACHED) {
      // Ajv keeps every schema it compiled: start again with an empty one
      this.#compiled.clear();
      this.#ajv = JsonSchemas.#create();
    }
    const validate = this.#ajv.compile(schema);
    this.#compiled.set(key, validate);
    return validate;
  }
}

/** Writes one validation error in a short sentence. */
function describe(error: ErrorObject): string {
  const field = error.instancePath.replaceAll('/', '.').replace(/^\./, '');
  if (error.keyword === 'additionalProperties') {
    return `unknown field "${String(error.params['additionalProperty'])}"`;
  }
  return `${field === '' ? '' : `"${field}" `}${error.message ?? 'is not valid'}`;
}
