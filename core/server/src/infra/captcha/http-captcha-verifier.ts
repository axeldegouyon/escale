import type { CaptchaVerifier, Logger } from '../../domain/ports/platform.ts';

const ENDPOINTS: Record<string, string> = {
  turnstile: 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
  hcaptcha: 'https://api.hcaptcha.com/siteverify',
  recaptcha: 'https://www.google.com/recaptcha/api/siteverify',
};
const TIMEOUT_MS = 5_000;

/** Checks a CAPTCHA token with its provider. The three of them share one request format. */
export class HttpCaptchaVerifier implements CaptchaVerifier {
  readonly #logger: Logger;

  constructor(logger: Logger) {
    this.#logger = logger;
  }

  /** @returns false for a wrong token, and also when the provider does not answer. */
  async verify(provider: string, secret: string, token: string): Promise<boolean> {
    const endpoint = ENDPOINTS[provider];
    if (!endpoint) return false;
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        // The visitor's address is not sent: the check works without it
        body: new URLSearchParams({ secret, response: token }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
      const result = (await response.json()) as { success?: unknown };
      return result.success === true;
    } catch (error) {
      this.#logger.warn('captcha provider unavailable', { reason: (error as Error).message });
      return false;
    }
  }
}
