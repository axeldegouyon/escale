import { DomainError } from '../../domain/errors.ts';
import { newId, type ID } from '../../domain/ids.ts';
import { supportedLanguage } from '../../domain/language.ts';
import type { Page, PageRequest } from '../../domain/page.ts';
import type { SettingsRepository } from '../../domain/ports/admin.ts';
import type {
  Customer,
  CustomerRepository,
  HostTokenVerifier,
} from '../../domain/ports/identity.ts';
import type {
  AccessTokens,
  CaptchaVerifier,
  Clock,
  SecretBox,
} from '../../domain/ports/platform.ts';
import type { CustomerPrincipal } from '../../domain/principal.ts';
import { acceptAttributes } from '../../domain/settings.ts';
import type { AuthService, Tokens } from './auth-service.ts';

/** Builds the principal of a customer, for work done on their behalf such as a ticket run. */
export function customerPrincipal(customer: Customer): CustomerPrincipal {
  return {
    kind: 'customer',
    id: customer.id,
    externalId: customer.externalId,
    email: customer.email,
    name: customer.name,
    attributes: customer.attributes,
    language: customer.language,
  };
}

interface Dependencies {
  verifier: HostTokenVerifier;
  captcha: CaptchaVerifier;
  customers: CustomerRepository;
  settings: SettingsRepository;
  auth: AuthService;
  tokens: AccessTokens;
  box: SecretBox;
  clock: Clock;
}

/** Recognizes the users of the host app, and gives visitors a session without an account. */
export class CustomerIdentityService {
  readonly #deps: Dependencies;

  constructor(dependencies: Dependencies) {
    this.#deps = dependencies;
  }

  /**
   * Opens a session from a token signed by the host app, and creates or updates the customer.
   * @throws DomainError when the token is refused; no customer is then created.
   */
  async sessionFromHostToken(token: string): Promise<{ tokens: Tokens; customer: Customer }> {
    const { settings, verifier, customers, box, clock, auth } = this.#deps;
    const [host, general] = await Promise.all([settings.host(), settings.general()]);
    const claims = await verifier.verify(token, {
      algorithm: host.tokenAlgorithm,
      secret: host.tokenSecretEncrypted
        ? box.open(host.tokenSecretEncrypted, 'host_settings.token_secret_encrypted:true')
        : null,
      publicKey: host.tokenPublicKey,
      issuer: host.tokenIssuer,
      audience: host.tokenAudience,
    });
    const customer = await customers.upsert(
      {
        externalId: claims.externalId,
        email: claims.email,
        name: claims.name,
        language: supportedLanguage(claims.language, general.languages, general.defaultLanguage),
        attributes: acceptAttributes(host.customerAttributeSchema, claims.claims),
      },
      clock.now(),
    );
    return { tokens: await auth.openCustomerSession(customer.id, customer.language), customer };
  }

  /**
   * Gives a visitor a short-lived token. Nothing is stored about them.
   * @throws DomainError when a CAPTCHA is configured and its token is missing or wrong.
   */
  async startVisitor(
    captchaToken: string | undefined,
    language: string | undefined,
  ): Promise<{ accessToken: string; expiresAt: Date }> {
    await this.assertHuman(captchaToken);
    const { settings, tokens, clock } = this.#deps;
    const { languages, defaultLanguage } = await settings.general();
    const { token, expiresAt } = await tokens.issue({
      sub: newId(),
      kind: 'visitor',
      lang: supportedLanguage(language, languages, defaultLanguage),
      authTime: Math.floor(clock.now().getTime() / 1000),
    });
    return { accessToken: token, expiresAt };
  }

  /** Checks a CAPTCHA token when a provider is configured. @throws DomainError when it fails. */
  async assertHuman(captchaToken: string | undefined): Promise<void> {
    const { settings, captcha, box } = this.#deps;
    const { captchaProvider, captchaSecretEncrypted } = await settings.general();
    if (captchaProvider === 'none') return;
    // A provider without its secret can check nothing: refuse instead of letting everyone in
    const valid =
      captchaToken !== undefined &&
      captchaSecretEncrypted !== null &&
      (await captcha.verify(
        captchaProvider,
        box.open(captchaSecretEncrypted, 'settings.captcha_secret_encrypted:true').toString(),
        captchaToken,
      ));
    if (!valid) {
      throw new DomainError('forbidden', 'The CAPTCHA check failed', { reason: 'captcha_failed' });
    }
  }

  find(id: ID): Promise<Customer | null> {
    return this.#deps.customers.find(id);
  }

  search(query: string | undefined, page: PageRequest): Promise<Page<Customer>> {
    return this.#deps.customers.search(query, page);
  }
}
