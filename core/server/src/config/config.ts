import { readFileSync } from 'node:fs';
import { Ajv } from 'ajv';
import {
  MANAGED_PROPERTIES,
  MANAGED_RULES,
  managedValues,
  type ManagedValue,
} from './managed-settings.ts';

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

/** What carries the emails. The address of the sender comes from the settings in both cases. */
export type EmailConfig = { driver: 'smtp' } | { driver: 'http'; url: string; secret: string };

/**
 * Everything the server reads from its environment. The rest lives in the settings tables, and
 * `managedSettings` holds the ones that the operator chose to set here too.
 */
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
  managedSettings: ManagedValue[];
  email: EmailConfig;
  identity: {
    staffSessionDays: number;
    customerSessionDays: number;
    invitationDays: number;
    passwordMinLength: number;
    /** Wrong proofs before an account has to wait between two tries. */
    freeAttempts: number;
  };
  limits: {
    requestsPerMinute: number;
    messagesPerMinute: number;
    signInsPerMinute: number;
    contactsPerMinute: number;
    contactsPerHour: number;
    toolEmailsPerHour: number;
    toolCallsPerMinute: number;
  };
  agent: {
    maxOutputTokens: number;
    callTimeoutSeconds: number;
    maxQuestions: number;
    maxComplaints: number;
    conversationMaxMessages: number;
  };
  llm: { timeoutSeconds: number; tries: number };
  knowledge: { minSimilarity: number; goodSimilarity: number };
  hostDatabase: { timeoutSeconds: number; poolSize: number; maxRows: number };
  /** Replies of a ticket within this time share one email. */
  emailGroupingMinutes: number;
  approvalDays: number;
  fileLinkMinutes: number;
  logoMaxBytes: number;
  /** Hour of the nightly work, in UTC. */
  nightHour: number;
  detailsRetentionDays: number;
  exportDays: number;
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
const ratio = (byDefault: number): object => ({
  type: 'number',
  minimum: 0,
  maximum: 1,
  default: byDefault,
});
/** Asks for variables when another one has a given value. */
const when = (variable: string, value: string, required: string[]): object => ({
  if: { properties: { [variable]: { const: value } }, required: [variable] },
  then: { required },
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
    ESCALE_LIMIT_CONTACTS_PER_MINUTE: integer(1, 1_000, 3),
    ESCALE_LIMIT_CONTACTS_PER_HOUR: integer(1, 1_000, 3),
    ESCALE_LIMIT_TOOL_EMAILS_PER_HOUR: integer(1, 100, 3),
    ESCALE_LIMIT_TOOL_CALLS_PER_MINUTE: integer(1, 10_000, 120),
    ESCALE_EMAIL_DRIVER: { enum: ['smtp', 'http'], default: 'smtp' },
    ESCALE_EMAIL_HTTP_URL: { type: 'string', pattern: '^https?://' },
    ESCALE_EMAIL_HTTP_SECRET: { type: 'string', minLength: 32, maxLength: 500 },
    ESCALE_EMAIL_GROUPING_MINUTES: integer(0, 60, 2),
    ESCALE_STAFF_SESSION_DAYS: integer(1, 90, 14),
    ESCALE_CUSTOMER_SESSION_DAYS: integer(1, 365, 30),
    ESCALE_INVITATION_DAYS: integer(1, 30, 7),
    // The contract refuses anything shorter, whatever the installation
    ESCALE_PASSWORD_MIN_LENGTH: integer(12, 128, 12),
    ESCALE_SIGN_IN_FREE_ATTEMPTS: integer(1, 20, 5),
    ESCALE_APPROVAL_DAYS: integer(1, 30, 7),
    ESCALE_AGENT_MAX_OUTPUT_TOKENS: integer(1_000, 128_000, 16_000),
    ESCALE_AGENT_CALL_TIMEOUT_SECONDS: integer(10, 600, 120),
    ESCALE_AGENT_MAX_QUESTIONS: integer(1, 20, 3),
    ESCALE_AGENT_MAX_COMPLAINTS: integer(1, 20, 2),
    ESCALE_CONVERSATION_MAX_MESSAGES: integer(20, 1_000, 200),
    ESCALE_LLM_TIMEOUT_SECONDS: integer(5, 600, 90),
    ESCALE_LLM_TRIES: integer(1, 5, 2),
    ESCALE_KNOWLEDGE_MIN_SIMILARITY: ratio(0.25),
    ESCALE_KNOWLEDGE_GOOD_SIMILARITY: ratio(0.4),
    ESCALE_HOST_DATABASE_TIMEOUT_SECONDS: integer(1, 60, 3),
    ESCALE_HOST_DATABASE_POOL: integer(1, 50, 5),
    ESCALE_HOST_DATABASE_MAX_ROWS: integer(1, 100, 100),
    ESCALE_FILE_LINK_MINUTES: integer(1, 60, 5),
    ESCALE_LOGO_MAX_BYTES: integer(1_024, 5_000_000, 204_800),
    ESCALE_NIGHT_HOUR: integer(0, 23, 3),
    ESCALE_DETAILS_RETENTION_DAYS: integer(1, 365, 30),
    ESCALE_EXPORT_DAYS: integer(1, 30, 7),
    ...MANAGED_PROPERTIES,
  },
  allOf: [
    when('ESCALE_FILES_DRIVER', 's3', [
      'ESCALE_S3_ENDPOINT',
      'ESCALE_S3_BUCKET',
      'ESCALE_S3_ACCESS_KEY_ID',
      'ESCALE_S3_SECRET_ACCESS_KEY',
    ]),
    when('ESCALE_EMAIL_DRIVER', 'http', ['ESCALE_EMAIL_HTTP_URL', 'ESCALE_EMAIL_HTTP_SECRET']),
    ...MANAGED_RULES,
  ],
};

/** Names of every variable the server reads. */
export const VARIABLE_NAMES: readonly string[] = Object.keys(SCHEMA.properties);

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
        error.keyword === 'required' || error.keyword === 'dependencies'
          ? `${(error.params as { missingProperty: string }).missingProperty} is required`
          : `${error.instancePath.slice(1)} ${error.message ?? 'is not valid'}`,
      );
    throw new ConfigError(`Invalid configuration: ${[...new Set(problems)].join('; ')}`);
  }
  const managedSettings = managedValues(values);
  assertDefaultLanguage(managedSettings);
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
      contactsPerMinute: get('LIMIT_CONTACTS_PER_MINUTE'),
      contactsPerHour: get('LIMIT_CONTACTS_PER_HOUR'),
      toolEmailsPerHour: get('LIMIT_TOOL_EMAILS_PER_HOUR'),
      toolCallsPerMinute: get('LIMIT_TOOL_CALLS_PER_MINUTE'),
    },
    managedSettings,
    email:
      get('EMAIL_DRIVER') === 'http'
        ? { driver: 'http', url: get('EMAIL_HTTP_URL'), secret: get('EMAIL_HTTP_SECRET') }
        : { driver: 'smtp' },
    identity: {
      staffSessionDays: get('STAFF_SESSION_DAYS'),
      customerSessionDays: get('CUSTOMER_SESSION_DAYS'),
      invitationDays: get('INVITATION_DAYS'),
      passwordMinLength: get('PASSWORD_MIN_LENGTH'),
      freeAttempts: get('SIGN_IN_FREE_ATTEMPTS'),
    },
    agent: {
      maxOutputTokens: get('AGENT_MAX_OUTPUT_TOKENS'),
      callTimeoutSeconds: get('AGENT_CALL_TIMEOUT_SECONDS'),
      maxQuestions: get('AGENT_MAX_QUESTIONS'),
      maxComplaints: get('AGENT_MAX_COMPLAINTS'),
      conversationMaxMessages: get('CONVERSATION_MAX_MESSAGES'),
    },
    llm: { timeoutSeconds: get('LLM_TIMEOUT_SECONDS'), tries: get('LLM_TRIES') },
    knowledge: {
      minSimilarity: get('KNOWLEDGE_MIN_SIMILARITY'),
      goodSimilarity: get('KNOWLEDGE_GOOD_SIMILARITY'),
    },
    hostDatabase: {
      timeoutSeconds: get('HOST_DATABASE_TIMEOUT_SECONDS'),
      poolSize: get('HOST_DATABASE_POOL'),
      maxRows: get('HOST_DATABASE_MAX_ROWS'),
    },
    emailGroupingMinutes: get('EMAIL_GROUPING_MINUTES'),
    approvalDays: get('APPROVAL_DAYS'),
    fileLinkMinutes: get('FILE_LINK_MINUTES'),
    logoMaxBytes: get('LOGO_MAX_BYTES'),
    nightHour: get('NIGHT_HOUR'),
    detailsRetentionDays: get('DETAILS_RETENTION_DAYS'),
    exportDays: get('EXPORT_DAYS'),
  };
}

/** Checks the one rule between two variables that a schema cannot say. */
function assertDefaultLanguage(settings: readonly ManagedValue[]): void {
  const valueOf = (field: string): unknown => settings.find((item) => item.field === field)?.value;
  const languages = valueOf('languages') as string[] | undefined;
  if (languages && !languages.includes(valueOf('defaultLanguage') as string)) {
    throw new ConfigError(
      'Invalid configuration: ESCALE_DEFAULT_LANGUAGE must be one of ESCALE_LANGUAGES',
    );
  }
}
