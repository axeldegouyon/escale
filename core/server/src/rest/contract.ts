import { readFileSync } from 'node:fs';
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { parse } from 'yaml';
import { DomainError } from '../domain/errors.ts';

const CONTRACT_URL = new URL('../../../../api/openapi.yaml', import.meta.url);
const DEFAULT_MAX_BYTES = 1_000_000;
const CONTRACT_KEYS = ['openapi', 'info', 'servers', 'security', 'tags', 'paths', 'components'];
const JSON_TYPE = 'application/json';
const EVENTS_TYPE = 'text/event-stream';

interface Parameter {
  name: string;
  in: 'path' | 'query';
  required?: boolean;
  schema: unknown;
}
interface RawOperation {
  operationId: string;
  'x-access': string[];
  'x-limit'?: LimitName;
  'x-max-bytes'?: number;
  parameters?: Parameter[];
  requestBody?: { content: Record<string, { schema: unknown }> };
  responses: Record<string, { content?: Record<string, { schema: unknown }> }>;
}
interface RawContract {
  info: { version: string };
  paths: Record<string, Record<string, RawOperation>>;
}

/** Names of the stricter rate limits. */
export type LimitName = 'sign-in' | 'message' | 'contact';
type Check = (value: unknown) => void;

/** One operation of the API, ready to be served. */
export interface Operation {
  id: string;
  method: string;
  /** Path in the form of the contract, such as `/v1/tickets/{id}`. */
  path: string;
  /** Who may call it; see the description of the contract. */
  access: string[];
  limit: LimitName | null;
  maxBytes: number;
  successStatus: number;
  reply: 'none' | 'json' | 'events' | 'file';
  upload: boolean;
  /** Checks and converts the parameters of the path and of the query. */
  checkPath: Check;
  checkQuery: Check;
  checkBody: Check | null;
}

/** The API contract: the one source of the routes, of the access rules and of the validation. */
export class Contract {
  readonly version: string;
  readonly operations: Operation[];
  readonly #ajv: Ajv2020;
  readonly #document: RawContract;

  constructor() {
    this.#document = parse(readFileSync(CONTRACT_URL, 'utf8')) as RawContract;
    this.version = this.#document.info.version;
    this.#ajv = createAjv(false).addSchema(this.#document, 'contract', false, false);
    // The values of a URL are text: this validator turns them into the type of the contract
    const urlAjv = createAjv(true).addSchema(this.#document, 'contract', false, false);
    this.operations = Object.entries(this.#document.paths).flatMap(([path, methods]) =>
      Object.entries(methods).map(([method, raw]) => this.#operation(path, method, raw, urlAjv)),
    );
  }

  /**
   * Gives a validator for the JSON answer of an operation, or for the data of one event. Tests
   * check every answer with it.
   */
  responseValidator(operationId: string): ValidateFunction | null {
    for (const [path, methods] of Object.entries(this.#document.paths)) {
      for (const [method, raw] of Object.entries(methods)) {
        if (raw.operationId !== operationId) continue;
        const [status, response] = successOf(raw);
        const type = [JSON_TYPE, EVENTS_TYPE].find((name) => response.content?.[name]);
        if (!type) return null;
        const pointer = pointerTo('paths', path, method, 'responses', status, 'content', type);
        return this.#ajv.compile({ $ref: `contract#${pointer}/schema` });
      }
    }
    return null;
  }

  #operation(path: string, method: string, raw: RawOperation, urlAjv: Ajv2020): Operation {
    const [status, response] = successOf(raw);
    const types = Object.keys(response.content ?? {});
    const bodyTypes = Object.keys(raw.requestBody?.content ?? {});
    const base = pointerTo('paths', path, method);
    const parametersIn = (place: Parameter['in']): Check => {
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      raw.parameters?.forEach((parameter, index) => {
        if (parameter.in !== place) return;
        properties[parameter.name] = { $ref: `contract#${base}/parameters/${index}/schema` };
        if (parameter.required) required.push(parameter.name);
      });
      const schema = { type: 'object', properties, required, additionalProperties: false };
      return checkWith(urlAjv.compile(schema));
    };
    return {
      id: raw.operationId,
      method: method.toUpperCase(),
      path,
      access: raw['x-access'],
      limit: raw['x-limit'] ?? null,
      maxBytes: raw['x-max-bytes'] ?? DEFAULT_MAX_BYTES,
      successStatus: Number(status),
      reply: replyKind(types[0]),
      upload: bodyTypes.includes('multipart/form-data'),
      checkPath: parametersIn('path'),
      checkQuery: parametersIn('query'),
      checkBody: bodyTypes.includes(JSON_TYPE)
        ? checkWith(
            this.#ajv.compile({
              $ref: `contract#${base}${pointerTo('requestBody', 'content', JSON_TYPE)}/schema`,
            }),
          )
        : null,
    };
  }
}

function createAjv(coerceTypes: boolean): Ajv2020 {
  const ajv = new Ajv2020({
    allErrors: false,
    coerceTypes,
    useDefaults: true,
    allowUnionTypes: true,
    strictRequired: false,
  });
  addFormats.default(ajv);
  // The schemas sit inside the contract, whose own keys are not keywords of JSON Schema
  ajv.addVocabulary(CONTRACT_KEYS);
  // Descriptive in the contract: files are not checked by JSON Schema
  ajv.addFormat('binary', true);
  return ajv;
}

function successOf(raw: RawOperation): [string, RawOperation['responses'][string]] {
  const found = Object.entries(raw.responses).find(([status]) => status.startsWith('2'));
  if (!found) throw new Error(`${raw.operationId} has no successful response`);
  return found;
}

function replyKind(type: string | undefined): Operation['reply'] {
  if (type === undefined) return 'none';
  if (type === EVENTS_TYPE) return 'events';
  return type === JSON_TYPE ? 'json' : 'file';
}

/** Writes a JSON Pointer that is safe inside the fragment of a URI. */
function pointerTo(...parts: string[]): string {
  return parts
    .map((part) => `/${encodeURIComponent(part.replaceAll('~', '~0').replaceAll('/', '~1'))}`)
    .join('');
}

function checkWith(validate: ValidateFunction): Check {
  return (value) => {
    if (!validate(value)) throw validationError(validate.errors ?? []);
  };
}

/** Names the field at fault without repeating its value, which may be personal. */
function validationError(errors: ErrorObject[]): DomainError {
  const fields: Record<string, string> = {};
  for (const error of errors) {
    const name =
      (error.params['missingProperty'] as string | undefined) ??
      (error.params['additionalProperty'] as string | undefined);
    const path = error.instancePath.slice(1).replaceAll('/', '.');
    const field = [path, name].filter(Boolean).join('.') || 'body';
    fields[field] ??= error.message ?? 'is not valid';
  }
  return new DomainError('invalid', 'The request is not valid', { fields });
}
