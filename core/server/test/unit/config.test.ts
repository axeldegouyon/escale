import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { parse } from 'yaml';
import { ConfigError, loadConfig, VARIABLE_NAMES } from '../../src/config/config.ts';

const ROOT = new URL('../../../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const REQUIRED = {
  ESCALE_DATABASE_URL: 'postgres://escale@localhost/escale',
  ESCALE_MASTER_KEY: randomBytes(32).toString('base64'),
};
const load = (variables: Record<string, string> = {}) => loadConfig({ ...REQUIRED, ...variables });
const refuses = (variables: Record<string, string>, message: RegExp): void => {
  assert.throws(
    () => load(variables),
    (error: Error) => {
      assert.ok(error instanceof ConfigError);
      assert.match(error.message, message);
      return true;
    },
  );
};

describe('the variables', () => {
  test('have a default, except the required ones', () => {
    const config = load();
    assert.deepEqual(config.managedSettings, []);
    assert.deepEqual(config.email, { driver: 'smtp' });
    assert.equal(config.identity.passwordMinLength, 12);
    assert.throws(() => loadConfig({}), /ESCALE_DATABASE_URL is required/);
  });

  test('set the settings of the admin app, with the types of the API', () => {
    const { managedSettings } = load({
      ESCALE_LANGUAGES: 'fr, en',
      ESCALE_DEFAULT_LANGUAGE: 'fr',
      ESCALE_TICKET_OVERDUE_HOURS: '0',
      ESCALE_LLM_MONTHLY_BUDGET: '12.5',
      ESCALE_SMTP_PORT: '2525',
    });
    const values = Object.fromEntries(managedSettings.map((item) => [item.field, item.value]));
    assert.deepEqual(values, {
      languages: ['fr', 'en'],
      defaultLanguage: 'fr',
      ticketOverdueHours: null,
      llmMonthlyBudgetMicros: 12_500_000,
      smtpPort: 2525,
    });
  });

  test('are refused by name when they are wrong or incomplete, without their value', () => {
    refuses({ ESCALE_TICKET_REOPEN_DAYS: '1000' }, /ESCALE_TICKET_REOPEN_DAYS/);
    refuses({ ESCALE_CAPTCHA_PROVIDER: 'hcaptcha' }, /ESCALE_CAPTCHA_SECRET is required/);
    refuses({ ESCALE_LANGUAGES: 'fr' }, /ESCALE_DEFAULT_LANGUAGE is required/);
    refuses({ ESCALE_LANGUAGES: 'fr', ESCALE_DEFAULT_LANGUAGE: 'en' }, /one of ESCALE_LANGUAGES/);
    refuses({ ESCALE_HOST_TOKEN_ALGORITHM: 'EdDSA' }, /ESCALE_HOST_TOKEN_PUBLIC_KEY is required/);
    refuses({ ESCALE_EMAIL_DRIVER: 'http' }, /ESCALE_EMAIL_HTTP_URL is required/);
    refuses({ ESCALE_PASSWORD_MIN_LENGTH: '8' }, /ESCALE_PASSWORD_MIN_LENGTH/);
    assert.throws(
      () => load({ ESCALE_HOST_TOKEN_SECRET: 'too-short' }),
      (error: Error) => !error.message.includes('too-short'),
    );
  });

  test('are all in .env.example, and all reach the container', () => {
    const example = read('.env.example');
    const compose = parse(read('compose.yaml')) as {
      services: { core: { environment: Record<string, unknown> } };
    };
    // The image sets where it listens and where its files are
    const fixed = new Set(['ESCALE_HOST', 'ESCALE_PORT', 'ESCALE_FILES_DIR']);
    for (const name of VARIABLE_NAMES) {
      assert.match(example, new RegExp(`^(# )?${name}=`, 'm'), `${name} is not in .env.example`);
      if (fixed.has(name)) continue;
      assert.ok(name in compose.services.core.environment, `${name} is not in compose.yaml`);
    }
  });
});
