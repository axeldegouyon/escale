import { contrastRatio, readableShade } from '../../domain/contrast.ts';
import { conflict, DomainError, invalid } from '../../domain/errors.ts';
import { newId } from '../../domain/ids.ts';
import { mediaTypeOf } from '../../domain/attachment.ts';
import type { SettingsRepository } from '../../domain/ports/admin.ts';
import type { EmailDnsChecker } from '../../domain/ports/communication.ts';
import type { FileStorage } from '../../domain/ports/files.ts';
import type { Clock, SecretBox, UnitOfWork } from '../../domain/ports/platform.ts';
import type {
  EmailDnsCheck,
  EmailSettings,
  HostSettings,
  Settings,
  ThemeColors,
  ThemeSettings,
} from '../../domain/settings.ts';
import { diffOf, type AuditActor, type AuditService } from '../tools/audit-service.ts';
import type { SettingsReader } from './settings-reader.ts';

const LOGO_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/webp']);
const HEX = /^#[0-9a-f]{6}$/i;
/** Claims of the host token that already have a meaning, so no attribute can take their name. */
const RESERVED_CLAIMS = new Set([
  'sub',
  'iss',
  'aud',
  'exp',
  'nbf',
  'iat',
  'jti',
  'email',
  'name',
  'language',
  'locale',
]);

/** `undefined` keeps a stored secret, `null` deletes it. */
type SecretInput = string | null | undefined;

export type GeneralInput = Partial<Omit<Settings, 'captchaSecretEncrypted'>> & {
  captchaSecret?: SecretInput;
};
export type EmailInput = Partial<
  Omit<EmailSettings, 'smtpPasswordEncrypted' | 'dnsCheck' | 'dnsCheckedAt'>
> & { smtpPassword?: SecretInput };
export type HostInput = Partial<Omit<HostSettings, 'tokenSecretEncrypted'>> & {
  tokenSecret?: SecretInput;
};
export type ThemeInput = Partial<Omit<ThemeSettings, 'logoStorageKey'>>;

export interface SettingsOptions {
  logoMaxBytes: number;
}

interface Dependencies {
  settings: SettingsRepository;
  reader: SettingsReader;
  dns: EmailDnsChecker;
  /** The logo is public: it is stored without encryption. */
  files: FileStorage;
  box: SecretBox;
  audit: AuditService;
  tx: UnitOfWork;
  clock: Clock;
}

/** Changes the settings of the installation. Secrets are written, never read back. */
export class SettingsService {
  readonly #deps: Dependencies;
  readonly #options: SettingsOptions;

  constructor(dependencies: Dependencies, options: SettingsOptions) {
    this.#deps = dependencies;
    this.#options = options;
  }

  general(): Promise<Settings> {
    return this.#deps.settings.general();
  }

  email(): Promise<EmailSettings> {
    return this.#deps.settings.email();
  }

  host(): Promise<HostSettings> {
    return this.#deps.settings.host();
  }

  theme(): Promise<ThemeSettings> {
    return this.#deps.settings.theme();
  }

  /** @throws DomainError when values contradict each other. */
  async updateGeneral(actor: AuditActor, input: GeneralInput): Promise<Settings> {
    const { settings, reader } = this.#deps;
    const before = await settings.general();
    const { captchaSecret, ...values } = input;
    const changes: Partial<Settings> = {
      ...values,
      ...this.#sealed('captchaSecretEncrypted', 'settings.captcha_secret_encrypted', captchaSecret),
    };
    const after = { ...before, ...changes };
    if (!after.languages.includes(after.defaultLanguage)) {
      throw invalid('defaultLanguage', 'It must be one of the languages');
    }
    if (changes.publicBaseUrl)
      changes.publicBaseUrl = originOf('publicBaseUrl', changes.publicBaseUrl);
    if (changes.corsAllowedOrigins) {
      changes.corsAllowedOrigins = changes.corsAllowedOrigins.map((origin) =>
        originOf('corsAllowedOrigins', origin),
      );
    }
    if (
      after.captchaProvider !== 'none' &&
      !(after.captchaSiteKey && after.captchaSecretEncrypted)
    ) {
      throw invalid('captchaSecret', 'A CAPTCHA needs its site key and its secret');
    }
    await this.#save(actor, 'general', before, changes, (staffId, now) =>
      settings.updateGeneral(changes, staffId, now),
    );
    reader.forget();
    return settings.general();
  }

  async updateEmail(actor: AuditActor, input: EmailInput): Promise<EmailSettings> {
    const { settings } = this.#deps;
    const before = await settings.email();
    const { smtpPassword, ...values } = input;
    const changes: Partial<EmailSettings> = {
      ...values,
      ...this.#sealed(
        'smtpPasswordEncrypted',
        'email_settings.smtp_password_encrypted',
        smtpPassword,
      ),
    };
    // The check of the old domain says nothing about the new one
    if (changes.fromAddress !== undefined && changes.fromAddress !== before.fromAddress) {
      Object.assign(changes, { dnsCheck: null, dnsCheckedAt: null });
    }
    await this.#save(actor, 'email', before, changes, (staffId, now) =>
      settings.updateEmail(changes, staffId, now),
    );
    return settings.email();
  }

  async updateHost(actor: AuditActor, input: HostInput): Promise<HostSettings> {
    const { settings } = this.#deps;
    const before = await settings.host();
    const { tokenSecret, ...values } = input;
    if (typeof tokenSecret === 'string' && Buffer.byteLength(tokenSecret) < 32) {
      throw invalid('tokenSecret', 'The secret needs at least 32 characters');
    }
    const names = (values.customerAttributeSchema ?? []).map((rule) => rule.name);
    if (new Set(names).size !== names.length) {
      throw invalid('customerAttributeSchema', 'Two attributes have the same name');
    }
    const reserved = names.find((name) => RESERVED_CLAIMS.has(name));
    if (reserved) {
      throw invalid('customerAttributeSchema', `"${reserved}" is a claim of the token itself`);
    }
    const changes: Partial<HostSettings> = {
      ...values,
      ...this.#sealed('tokenSecretEncrypted', 'host_settings.token_secret_encrypted', tokenSecret),
    };
    const after = { ...before, ...changes };
    if (after.tokenAlgorithm === 'EdDSA' && !after.tokenPublicKey) {
      throw invalid('tokenPublicKey', 'EdDSA needs the public key of the host');
    }
    await this.#save(actor, 'host', before, changes, (staffId, now) =>
      settings.updateHost(changes, staffId, now),
    );
    return settings.host();
  }

  /** Saves the look of the Web template. @throws DomainError when a pair of colours is unreadable. */
  async updateTheme(actor: AuditActor, input: ThemeInput): Promise<ThemeSettings> {
    const { settings } = this.#deps;
    const before = await settings.theme();
    for (const mode of ['light', 'dark'] as const) {
      const colors = input.colors?.[mode];
      if (colors) assertReadable(mode, colors);
    }
    await this.#save(actor, 'theme', before, input, (staffId, now) =>
      settings.updateTheme(input, staffId, now),
    );
    return settings.theme();
  }

  /** Stores a logo, or removes it. SVG is refused: it can hold scripts. */
  async setLogo(
    actor: AuditActor,
    file: { name: string; data: Buffer } | null,
  ): Promise<ThemeSettings> {
    const { settings, files } = this.#deps;
    const { logoStorageKey: old } = await settings.theme();
    let logoStorageKey: string | null = null;
    if (file) {
      const type = mediaTypeOf(file.name, file.data);
      if (!type || !LOGO_TYPES.has(type))
        throw invalid('file', 'The logo must be PNG, JPEG or WebP');
      const { logoMaxBytes } = this.#options;
      if (file.data.length > logoMaxBytes) {
        throw new DomainError(
          'too_large',
          `The logo is over ${Math.floor(logoMaxBytes / 1024)} KB`,
        );
      }
      logoStorageKey = `theme/${newId()}.${type.slice('image/'.length)}`;
      await files.put(logoStorageKey, file.data);
    }
    await this.#save(actor, 'theme', { logoStorageKey: old }, { logoStorageKey }, (staffId, now) =>
      settings.updateTheme({ logoStorageKey }, staffId, now),
    );
    if (old) await files.delete(old);
    return settings.theme();
  }

  /** Reads the logo, or gives `null` when there is none. */
  async logo(): Promise<{ data: Buffer; mediaType: string } | null> {
    const { logoStorageKey } = await this.#deps.settings.theme();
    if (!logoStorageKey) return null;
    const data = await this.#deps.files.get(logoStorageKey);
    return data ? { data, mediaType: `image/${logoStorageKey.split('.').at(-1)!}` } : null;
  }

  /** Looks for the SPF, DKIM and DMARC records of the sending domain and keeps the answer. */
  async checkEmailDomain(actor: AuditActor, dkimSelector?: string): Promise<EmailDnsCheck> {
    const { settings, dns, clock } = this.#deps;
    const domain = (await settings.email()).fromAddress?.split('@')[1];
    if (!domain) throw conflict('Set the sender address first');
    const dnsCheck = await dns.check(domain, dkimSelector);
    const staffId = actor.kind === 'staff' ? actor.id : null;
    await settings.updateEmail({ dnsCheck, dnsCheckedAt: clock.now() }, staffId, clock.now());
    return dnsCheck;
  }

  #sealed(field: string, column: string, value: SecretInput): Record<string, Buffer | null> {
    if (value === undefined) return {};
    return { [field]: value === null ? null : this.#deps.box.seal(value, `${column}:true`) };
  }

  async #save(
    actor: AuditActor,
    area: string,
    before: object,
    changes: object,
    write: (staffId: string | null, now: Date) => Promise<void>,
  ): Promise<void> {
    const { tx, audit, clock } = this.#deps;
    const diff = diffOf(before as Record<string, unknown>, changes as Record<string, unknown>);
    await tx.withinTx(async () => {
      await write(actor.kind === 'staff' ? actor.id : null, clock.now());
      await audit.record(actor, `settings.${area}_updated`, { kind: 'settings' }, diff);
    });
  }
}

/** Checks that a value is an origin, without a path. */
function originOf(field: string, value: string): string {
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.pathname !== '/' || url.search) {
    throw invalid(field, 'An address such as https://help.example.com is needed, without a path');
  }
  return url.origin;
}

/** Checks the pairs of colours a text uses against WCAG 2.2 AA. */
function assertReadable(mode: string, colors: ThemeColors): void {
  const pairs = [
    ['onPrimary', 'primary'],
    ['text', 'background'],
    ['text', 'surface'],
    ['primary', 'background'],
  ] as const;
  const fields: Record<string, string> = {};
  for (const [name, color] of Object.entries(colors)) {
    if (!HEX.test(color)) fields[`${mode}.${name}`] = 'A colour such as #1a73e8 is needed';
  }
  if (Object.keys(fields).length === 0) {
    for (const [front, back] of pairs) {
      const ratio = contrastRatio(colors[front], colors[back]);
      if (ratio >= 4.5) continue;
      const better = readableShade(colors[front], colors[back]);
      fields[`${mode}.${front}`] =
        `Its contrast on ${back} is ${ratio.toFixed(1)}, below 4.5. Try ${better}`;
    }
  }
  if (Object.keys(fields).length > 0) {
    throw new DomainError('invalid', 'Some colours are not readable', {
      fields,
      reason: 'contrast',
    });
  }
}
