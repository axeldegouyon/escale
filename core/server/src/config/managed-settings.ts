import type { EmailSettings, HostSettings, Settings } from '../domain/settings.ts';

/** Areas of the settings that the environment can set. The look and the content stay in the admin app. */
export type ManagedArea = 'general' | 'email' | 'host';

/** A setting whose value comes from the environment instead of the admin app. */
export interface ManagedValue {
  area: ManagedArea;
  /** Field of the settings; a secret goes to its encrypted field once it is sealed. */
  field: string;
  variable: string;
  value: unknown;
  isSecret: boolean;
}

interface Definition {
  area: ManagedArea;
  field: string;
  schema: object;
  isSecret?: boolean;
  /** Turns the checked variable into the value of the field. */
  convert?: (value: never) => unknown;
}

const LANGUAGE = '[a-z]{2}(-[A-Z]{2})?';
const ORIGIN = String.raw`https?://[^/\s,]+`;

const text = (minLength: number, maxLength: number): object => ({
  type: 'string',
  minLength,
  maxLength,
});
const integer = (minimum: number, maximum: number): object => ({
  type: 'integer',
  minimum,
  maximum,
});
const matching = (pattern: string, maxLength = 2_000): object => ({
  type: 'string',
  pattern: `^${pattern}$`,
  maxLength,
});
const listOf = (pattern: string): object => matching(String.raw`${pattern}(\s*,\s*${pattern})*`);
const toList = (value: string): string[] => value.split(',').map((item) => item.trim());

const general = (field: keyof Settings, schema: object, more = {}): Definition => ({
  ...{ area: 'general', field, schema },
  ...more,
});
const email = (field: keyof EmailSettings, schema: object, more = {}): Definition => ({
  ...{ area: 'email', field, schema },
  ...more,
});
const host = (field: keyof HostSettings, schema: object, more = {}): Definition => ({
  ...{ area: 'host', field, schema },
  ...more,
});

/** Every setting the environment can set, with the same bounds as the API. */
const DEFINITIONS: Readonly<Record<string, Definition>> = {
  ESCALE_INSTANCE_NAME: general('instanceName', text(1, 100)),
  ESCALE_PUBLIC_URL: general('publicBaseUrl', matching(ORIGIN)),
  ESCALE_DEFAULT_LANGUAGE: general('defaultLanguage', matching(LANGUAGE)),
  ESCALE_LANGUAGES: general('languages', listOf(LANGUAGE), { convert: toList }),
  ESCALE_CORS_ALLOWED_ORIGINS: general('corsAllowedOrigins', listOf(ORIGIN), { convert: toList }),
  ESCALE_TICKET_NUMBER_PREFIX: general('ticketNumberPrefix', matching('[A-Z]{2,6}')),
  ESCALE_ATTACHMENTS_TO_AI: general('attachmentsToAi', { type: 'boolean' }),
  ESCALE_ATTACHMENT_MAX_BYTES: general('attachmentMaxBytes', integer(1_024, 52_428_800)),
  ESCALE_TICKET_RETENTION_MONTHS: general('ticketRetentionMonths', integer(1, 120)),
  ESCALE_CONVERSATION_AUTOCLOSE_HOURS: general('conversationAutocloseHours', integer(1, 24)),
  ESCALE_TICKET_WAITING_AUTOSOLVE_DAYS: general('ticketWaitingAutosolveDays', integer(1, 90)),
  ESCALE_TICKET_REOPEN_DAYS: general('ticketReopenDays', integer(1, 90)),
  ESCALE_ACTION_TTL_MINUTES: general('actionTtlMinutes', integer(1, 1_440)),
  ESCALE_STAFF_TOTP_REQUIRED: general('staffTotpRequired', { type: 'boolean' }),
  ESCALE_STEP_UP_MINUTES: general('stepUpMinutes', integer(1, 5)),
  // 0 turns the alert off, as an empty field does in the admin app
  ESCALE_TICKET_OVERDUE_HOURS: general('ticketOverdueHours', integer(0, 720), {
    convert: (hours: number) => (hours === 0 ? null : hours),
  }),
  ESCALE_LLM_MONTHLY_BUDGET: general(
    'llmMonthlyBudgetMicros',
    { type: 'number', minimum: 0, maximum: 1_000_000_000 },
    { convert: (amount: number) => Math.round(amount * 1_000_000) },
  ),
  ESCALE_CAPTCHA_PROVIDER: general('captchaProvider', {
    enum: ['none', 'turnstile', 'hcaptcha', 'recaptcha'],
  }),
  ESCALE_CAPTCHA_SITE_KEY: general('captchaSiteKey', text(1, 200)),
  ESCALE_CAPTCHA_SECRET: general('captchaSecretEncrypted', text(1, 500), { isSecret: true }),

  ESCALE_EMAIL_FROM_ADDRESS: email('fromAddress', matching(String.raw`[^@\s<>"]+@[^@\s<>"]+`, 254)),
  ESCALE_EMAIL_FROM_NAME: email('fromName', text(1, 100)),
  ESCALE_SMTP_HOST: email('smtpHost', text(1, 253)),
  ESCALE_SMTP_PORT: email('smtpPort', integer(1, 65_535)),
  ESCALE_SMTP_TLS: email('smtpTls', { enum: ['none', 'starttls', 'tls'] }),
  ESCALE_SMTP_USERNAME: email('smtpUsername', text(1, 254)),
  ESCALE_SMTP_PASSWORD: email('smtpPasswordEncrypted', text(1, 500), { isSecret: true }),

  ESCALE_HOST_TOKEN_ALGORITHM: host('tokenAlgorithm', { enum: ['HS256', 'EdDSA'] }),
  ESCALE_HOST_TOKEN_SECRET: host('tokenSecretEncrypted', text(32, 1_000), { isSecret: true }),
  ESCALE_HOST_TOKEN_PUBLIC_KEY: host('tokenPublicKey', text(1, 5_000)),
  ESCALE_HOST_TOKEN_ISSUER: host('tokenIssuer', text(1, 500)),
  ESCALE_HOST_TOKEN_AUDIENCE: host('tokenAudience', text(1, 500)),
};

/** Schemas of the variables. None has a default: without a variable, the admin app decides. */
export const MANAGED_PROPERTIES: Readonly<Record<string, object>> = Object.fromEntries(
  Object.entries(DEFINITIONS).map(([variable, { schema }]) => [variable, schema]),
);

/** Variables that make sense together only. */
export const MANAGED_RULES: readonly object[] = [
  {
    dependencies: {
      ESCALE_LANGUAGES: ['ESCALE_DEFAULT_LANGUAGE'],
      ESCALE_DEFAULT_LANGUAGE: ['ESCALE_LANGUAGES'],
      ESCALE_CAPTCHA_SITE_KEY: ['ESCALE_CAPTCHA_PROVIDER'],
      ESCALE_CAPTCHA_SECRET: ['ESCALE_CAPTCHA_PROVIDER'],
    },
  },
  {
    if: {
      properties: { ESCALE_CAPTCHA_PROVIDER: { enum: ['turnstile', 'hcaptcha', 'recaptcha'] } },
      required: ['ESCALE_CAPTCHA_PROVIDER'],
    },
    then: { required: ['ESCALE_CAPTCHA_SITE_KEY', 'ESCALE_CAPTCHA_SECRET'] },
  },
  {
    if: {
      properties: { ESCALE_HOST_TOKEN_ALGORITHM: { const: 'EdDSA' } },
      required: ['ESCALE_HOST_TOKEN_ALGORITHM'],
    },
    then: { required: ['ESCALE_HOST_TOKEN_PUBLIC_KEY'] },
  },
];

/** Gives the settings found among the checked variables. */
export function managedValues(variables: Readonly<Record<string, unknown>>): ManagedValue[] {
  return Object.entries(DEFINITIONS).flatMap(([variable, definition]) => {
    const raw = variables[variable];
    if (raw === undefined) return [];
    const { area, field, isSecret = false, convert } = definition;
    const value = convert ? convert(raw as never) : raw;
    return [{ area, field, variable, value, isSecret }];
  });
}
