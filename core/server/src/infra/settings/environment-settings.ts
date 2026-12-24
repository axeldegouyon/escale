import type { ManagedArea, ManagedValue } from '../../config/managed-settings.ts';
import { conflict } from '../../domain/errors.ts';
import type { ID } from '../../domain/ids.ts';
import type { ManagedSettings, SettingsRepository } from '../../domain/ports/admin.ts';
import type { SecretBox } from '../../domain/ports/platform.ts';
import type {
  EmailSettings,
  HostSettings,
  Settings,
  ThemeSettings,
} from '../../domain/settings.ts';

/** Column each secret is sealed for, the same as when the admin app writes it. */
const SECRET_CONTEXTS: Readonly<Record<string, string>> = {
  captchaSecretEncrypted: 'settings.captcha_secret_encrypted:true',
  smtpPasswordEncrypted: 'email_settings.smtp_password_encrypted:true',
  tokenSecretEncrypted: 'host_settings.token_secret_encrypted:true',
};

interface Area {
  values: Record<string, unknown>;
  /** Variable of each field, under its name in the API. */
  variables: Record<string, string>;
}

/**
 * Lays the settings of the environment over the stored ones, so that the rest of the server
 * reads them all the same way. A field the environment sets cannot be changed elsewhere.
 */
export class EnvironmentSettings implements SettingsRepository, ManagedSettings {
  readonly #stored: SettingsRepository;
  readonly #areas: Record<ManagedArea, Area> = {
    general: { values: {}, variables: {} },
    email: { values: {}, variables: {} },
    host: { values: {}, variables: {} },
  };

  constructor(stored: SettingsRepository, managed: readonly ManagedValue[], box: SecretBox) {
    this.#stored = stored;
    for (const { area, field, variable, value, isSecret } of managed) {
      const { values, variables } = this.#areas[area];
      values[field] = isSecret ? box.seal(value as string, SECRET_CONTEXTS[field]!) : value;
      variables[apiName(field)] = variable;
    }
  }

  managedFields(area: ManagedArea): Readonly<Record<string, string>> {
    return this.#areas[area].variables;
  }

  ensure(
    initial: { publicBaseUrl: string | null; corsAllowedOrigins: string[] },
    now: Date,
  ): Promise<void> {
    return this.#stored.ensure(initial, now);
  }

  async general(): Promise<Settings> {
    return { ...(await this.#stored.general()), ...this.#areas.general.values };
  }

  async email(): Promise<EmailSettings> {
    const settings: EmailSettings = {
      ...(await this.#stored.email()),
      ...this.#areas.email.values,
    };
    // The stored check may be the one of the domain used before the variable was set
    const isCurrent = settings.dnsCheck?.domain === settings.fromAddress?.split('@')[1];
    return isCurrent ? settings : { ...settings, dnsCheck: null, dnsCheckedAt: null };
  }

  async host(): Promise<HostSettings> {
    return { ...(await this.#stored.host()), ...this.#areas.host.values };
  }

  theme(): Promise<ThemeSettings> {
    return this.#stored.theme();
  }

  async updateGeneral(changes: Partial<Settings>, staffId: ID | null, now: Date): Promise<void> {
    this.#assertFree('general', changes);
    await this.#stored.updateGeneral(changes, staffId, now);
  }

  async updateEmail(changes: Partial<EmailSettings>, staffId: ID | null, now: Date): Promise<void> {
    this.#assertFree('email', changes);
    await this.#stored.updateEmail(changes, staffId, now);
  }

  async updateHost(changes: Partial<HostSettings>, staffId: ID | null, now: Date): Promise<void> {
    this.#assertFree('host', changes);
    await this.#stored.updateHost(changes, staffId, now);
  }

  updateTheme(changes: Partial<ThemeSettings>, staffId: ID | null, now: Date): Promise<void> {
    return this.#stored.updateTheme(changes, staffId, now);
  }

  /** @throws DomainError when a change would have no effect because the environment wins. */
  #assertFree(area: ManagedArea, changes: object): void {
    for (const field of Object.keys(changes)) {
      const variable = this.#areas[area].variables[apiName(field)];
      if (variable) throw conflict(`"${apiName(field)}" is set by ${variable} on the server`);
    }
  }
}

/** Gives the name of a field in the API, where a secret does not say how it is stored. */
function apiName(field: string): string {
  return field.replace(/Encrypted$/, '');
}
