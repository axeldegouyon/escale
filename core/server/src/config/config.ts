import { readFileSync } from 'node:fs';
import { Ajv } from 'ajv';

export type FilesConfig =
  | { driver: 'local'; directory: string }
  | {
      driver: 's3';
      endpoint: string;
      bucket: string;
      region: string;
      accessKeyId: string;
      secretAccessKey: string;
    };

/** Everything the server reads from its environment. The rest lives in the settings tables. */
export interface Config {
  databaseUrl: string;
  databasePool: number;
  masterKey: Buffer;
  previousMasterKey: Buffer | null;
  host: string;
  port: number;
  /** Number of reverse proxies in front of the server, to find the address of a client. */
  trustedProxies: number;
  files: FilesConfig;
  clamav: { host: string; port: number } | null;
  /** Lets webhooks reach a host app on the same private network. */
  webhooksPrivateNetwork: boolean;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  jobConcurrency: number;
  /** Base URL of the Web template, used for the first start only. */
  initialWebUrl: string | null;
  limits: { requestsPerMinute: number; messagesPerMinute: number; signInsPerMinute: number };
}

/** The configuration is missing or wrong: the message names the variables. */
export class ConfigError extends Error {}

const text = (maxLength = 2_000): object => ({ type: 'string', minLength: 1, maxLength });
const integer = (minimum: number, maximum: number, byDefault: number): object => ({
  type: 'integer',
  minimum,
  maximum,
  default: byDefault,
});

const SCHEMA = {
  type: 'object',
  required: ['ESCALE_DATABASE_URL', 'ESCALE_MASTER_KEY'],
  properties: {
    ESCALE_DATABASE_URL: { type: 'string', pattern: '^postgres(ql)?://' },
    ESCALE_DATABASE_POOL: integer(2, 100, 10),
    ESCALE_MASTER_KEY: { type: 'string', pattern: '^[A-Za-z0-9+/_-]{43}=?$' },
    ESCALE_MASTER_KEY_PREVIOUS: { type: 'string', pattern: '^[A-Za-z0-9+/_-]{43}=?$' },
    ESCALE_HOST: { ...text(), default: '0.0.0.0' },
    ESCALE_PORT: integer(0, 65_535, 8080),
    ESCALE_TRUSTED_PROXIES: integer(0, 5, 0),
    ESCALE_FILES_DRIVER: { enum: ['local', 's3'], default: 'local' },
    ESCALE_FILES_DIR: { ...text(), default: './data' },
    ESCALE_S3_ENDPOINT: { type: 'string', pattern: '^https?://' },
    ESCALE_S3_BUCKET: text(),
    ESCALE_S3_REGION: { ...text(), default: 'auto' },
    ESCALE_S3_ACCESS_KEY_ID: text(),
    ESCALE_S3_SECRET_ACCESS_KEY: text(),
    ESCALE_CLAMAV_HOST: text(),
    ESCALE_CLAMAV_PORT: integer(1, 65_535, 3310),
    ESCALE_WEBHOOKS_PRIVATE_NETWORK: { type: 'boolean', default: false },
    ESCALE_LOG_LEVEL: { enum: ['debug', 'info', 'warn', 'error'], default: 'info' },
    ESCALE_JOB_CONCURRENCY: integer(0, 50, 4),
    ESCALE_INITIAL_WEB_URL: { type: 'string', pattern: '^https?://[^/]+$' },
    ESCALE_LIMIT_REQUESTS_PER_MINUTE: integer(1, 100_000, 300),
    ESCALE_LIMIT_MESSAGES_PER_MINUTE: integer(1, 10_000, 20),
    ESCALE_LIMIT_SIGN_INS_PER_MINUTE: integer(1, 10_000, 10),
  },
  if: { properties: { ESCALE_FILES_DRIVER: { const: 's3' } }, required: ['ESCALE_FILES_DRIVER'] },
  then: {
    required: [
      'ESCALE_S3_ENDPOINT',
      'ESCALE_S3_BUCKET',
      'ESCALE_S3_ACCESS_KEY_ID',
      'ESCALE_S3_SECRET_ACCESS_KEY',
    ],
  },
};

interface Variables {
  [name: string]: unknown;
}

/** Collects the ESCALE_ variables; `NAME_FILE` reads the value from a file, such as a secret. */
function readVariables(env: NodeJS.ProcessEnv): Variables {
  const values: Variables = {};
  for (const [name, value] of Object.entries(env)) {
    // An empty value is what Docker Compose passes for a variable that is not set
    if (!name.startsWith('ESCALE_') || value === undefined || value === '') continue;
    if (name.endsWith('_FILE')) {
      try {
        values[name.slice(0, -'_FILE'.length)] = readFileSync(value, 'utf8').trim();
      } catch {
        throw new ConfigError(`${name}: the file cannot be read`);
      }
    } else {
      values[name] = value;
    }
  }
  return values;
}

/**
 * Reads and checks the configuration.
 * @throws ConfigError naming every variable that is missing or wrong, without its value.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const values = readVariables(env);
  const validate = new Ajv({
    allErrors: true,
    coerceTypes: true,
    useDefaults: true,
    strict: false,
  }).compile(SCHEMA);
  if (!validate(values)) {
    const problems = (validate.errors ?? [])
      .filter((error) => error.keyword !== 'if')
      .map((error) =>
        error.keyword === 'required'
          ? `${(error.params as { missingProperty: string }).missingProperty} is required`
          : `${error.instancePath.slice(1)} ${error.message ?? 'is not valid'}`,
      );
    throw new ConfigError(`Invalid configuration: ${[...new Set(problems)].join('; ')}`);
  }
  const get = <T>(name: string): T => values[`ESCALE_${name}`] as T;
  const key = (name: string): Buffer | null => {
    const encoded = get<string | undefined>(name);
    return encoded === undefined ? null : Buffer.from(encoded, 'base64');
  };
  return {
    databaseUrl: get('DATABASE_URL'),
    databasePool: get('DATABASE_POOL'),
    masterKey: key('MASTER_KEY')!,
    previousMasterKey: key('MASTER_KEY_PREVIOUS'),
    host: get('HOST'),
    port: get('PORT'),
    trustedProxies: get('TRUSTED_PROXIES'),
    files:
      get('FILES_DRIVER') === 's3'
        ? {
            driver: 's3',
            endpoint: get('S3_ENDPOINT'),
            bucket: get('S3_BUCKET'),
            region: get('S3_REGION'),
            accessKeyId: get('S3_ACCESS_KEY_ID'),
            secretAccessKey: get('S3_SECRET_ACCESS_KEY'),
          }
        : { driver: 'local', directory: get('FILES_DIR') },
    clamav: get('CLAMAV_HOST') ? { host: get('CLAMAV_HOST'), port: get('CLAMAV_PORT') } : null,
    webhooksPrivateNetwork: get('WEBHOOKS_PRIVATE_NETWORK'),
    logLevel: get('LOG_LEVEL'),
    jobConcurrency: get('JOB_CONCURRENCY'),
    initialWebUrl: get('INITIAL_WEB_URL') ?? null,
    limits: {
      requestsPerMinute: get('LIMIT_REQUESTS_PER_MINUTE'),
      messagesPerMinute: get('LIMIT_MESSAGES_PER_MINUTE'),
      signInsPerMinute: get('LIMIT_SIGN_INS_PER_MINUTE'),
    },
  };
}
