import { importSPKI, jwtVerify, type JWTPayload } from 'jose';
import { DomainError } from '../../domain/errors.ts';
import type { HostClaims, HostTokenKey, HostTokenVerifier } from '../../domain/ports/identity.ts';
import type { Clock } from '../../domain/ports/platform.ts';

const STANDARD_CLAIMS = new Set([
  'iss',
  'sub',
  'aud',
  'exp',
  'nbf',
  'iat',
  'jti',
  'email',
  'name',
  'language',
]);
const MAX_LIFETIME_SECONDS = 3_600;
const EMAIL = /^[^@\s<>"]+@[^@\s<>"]+$/;

/** Checks the short-lived JWT the host app signs for a customer. */
export class JwtHostTokenVerifier implements HostTokenVerifier {
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  async verify(token: string, key: HostTokenKey): Promise<HostClaims> {
    const payload = await this.#payload(token, key);
    const text = (name: string, maxLength: number): string | null => {
      const value = payload[name];
      return typeof value === 'string' && value.trim() !== '' && value.length <= maxLength
        ? value.trim()
        : null;
    };
    const externalId = text('sub', 200);
    if (!externalId) throw refused('The host token has no usable "sub" claim');
    const email = text('email', 254)?.toLowerCase() ?? null;
    return {
      externalId,
      email: email && EMAIL.test(email) ? email : null,
      name: text('name', 200),
      language: text('language', 5),
      claims: Object.fromEntries(
        Object.entries(payload).filter(([name]) => !STANDARD_CLAIMS.has(name)),
      ),
    };
  }

  async #payload(token: string, key: HostTokenKey): Promise<JWTPayload> {
    try {
      const secret =
        key.algorithm === 'HS256'
          ? key.secret
          : key.publicKey && (await importSPKI(key.publicKey, 'EdDSA'));
      if (!secret) throw new Error('No key');
      const { payload } = await jwtVerify(token, secret, {
        // The algorithm comes from the settings, never from the token
        algorithms: [key.algorithm],
        requiredClaims: ['sub', 'exp', 'iat', ...(key.audience ? ['aud'] : [])],
        maxTokenAge: MAX_LIFETIME_SECONDS,
        clockTolerance: 5,
        currentDate: this.#clock.now(),
        ...(key.issuer ? { issuer: key.issuer } : {}),
        ...(key.audience ? { audience: key.audience } : {}),
      });
      return payload;
    } catch {
      throw refused('The host token is expired or not valid');
    }
  }
}

/** Builds the error of a refused token, without the reason a forger could use. */
function refused(message: string): DomainError {
  return new DomainError('unauthenticated', message);
}
