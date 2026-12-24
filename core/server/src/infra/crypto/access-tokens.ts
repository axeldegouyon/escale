import { jwtVerify, SignJWT } from 'jose';
import type { AccessClaims, AccessTokens, Clock } from '../../domain/ports/platform.ts';
import { deriveKey } from './secret-box.ts';

const ISSUER = 'escale';
const AUDIENCE = 'escale-api';
const LIFETIME_SECONDS = 600;
/** A visitor has no refresh token, so the token itself lasts as long as a visit. */
const VISITOR_LIFETIME_SECONDS = 4 * 3600;

/** Short-lived HS256 tokens signed with a key derived from the master key. */
export class HmacAccessTokens implements AccessTokens {
  readonly #key: Buffer;
  readonly #clock: Clock;

  constructor(masterKey: Buffer, clock: Clock) {
    this.#key = deriveKey(masterKey, 'access-token');
    this.#clock = clock;
  }

  async issue(claims: AccessClaims): Promise<{ token: string; expiresAt: Date }> {
    const now = Math.floor(this.#clock.now().getTime() / 1000);
    const lifetime = claims.kind === 'visitor' ? VISITOR_LIFETIME_SECONDS : LIFETIME_SECONDS;
    const token = await new SignJWT({
      kind: claims.kind,
      lang: claims.lang,
      auth_time: claims.authTime,
      ...(claims.sid ? { sid: claims.sid } : {}),
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'at+jwt' })
      .setSubject(claims.sub)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(now)
      .setExpirationTime(now + lifetime)
      .sign(this.#key);
    return { token, expiresAt: new Date((now + lifetime) * 1000) };
  }

  async verify(token: string): Promise<AccessClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.#key, {
        algorithms: ['HS256'],
        typ: 'at+jwt',
        issuer: ISSUER,
        audience: AUDIENCE,
        currentDate: this.#clock.now(),
      });
      return {
        sub: payload.sub!,
        kind: payload['kind'] as AccessClaims['kind'],
        lang: payload['lang'] as string,
        authTime: payload['auth_time'] as number,
        ...(payload['sid'] ? { sid: payload['sid'] as string } : {}),
      };
    } catch {
      return null;
    }
  }
}
