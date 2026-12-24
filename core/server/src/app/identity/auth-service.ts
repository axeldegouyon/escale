import { randomBytes } from 'node:crypto';
import { conflict, DomainError, forbidden, invalid, notFound } from '../../domain/errors.ts';
import { newId, type ID } from '../../domain/ids.ts';
import type {
  ApiKey,
  ApiKeyRepository,
  CustomerRepository,
  OneTimeTokenRepository,
  Session,
  SessionRepository,
  StaffRepository,
  StaffUser,
} from '../../domain/ports/identity.ts';
import type {
  AccessTokens,
  Clock,
  PasswordHasher,
  SecretBox,
  UnitOfWork,
} from '../../domain/ports/platform.ts';
import type { ApiScope, Principal, StaffPrincipal } from '../../domain/principal.ts';
import { base32, matchTotp } from '../../domain/totp.ts';
import type { SettingsReader } from '../admin/settings-reader.ts';
import { auditActor, type AuditService } from '../tools/audit-service.ts';
import { randomToken, tokenHash } from './tokens.ts';

export interface Tokens {
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}

export interface Proof {
  password?: string | undefined;
  totp?: string | undefined;
  recoveryCode?: string | undefined;
}

export interface AuthOptions {
  /** Days a session lasts without being used. */
  staffSessionDays: number;
  customerSessionDays: number;
  passwordMinLength: number;
  /** Wrong proofs before an account has to wait between two tries. */
  freeAttempts: number;
}

const DAY_MS = 86_400_000;
/** The last use of a key is precise to the minute, which spares a write on every request. */
const KEY_TOUCH_MS = 60_000;
/** Time during which a second use of a refresh token is a retry, not a theft. */
const REUSE_GRACE_MS = 10_000;
const TOTP_CONTEXT = 'staff_users.totp_secret_encrypted';

interface Dependencies {
  staff: StaffRepository;
  customers: CustomerRepository;
  sessions: SessionRepository;
  apiKeys: ApiKeyRepository;
  oneTimeTokens: OneTimeTokenRepository;
  hasher: PasswordHasher;
  tokens: AccessTokens;
  box: SecretBox;
  settings: SettingsReader;
  audit: AuditService;
  tx: UnitOfWork;
  clock: Clock;
}

/** Signs staff in, keeps the sessions of staff and customers, and checks every credential. */
export class AuthService {
  readonly #deps: Dependencies;
  readonly #options: AuthOptions;
  #decoyHash: Promise<string> | null = null;

  constructor(dependencies: Dependencies, options: AuthOptions) {
    this.#deps = dependencies;
    this.#options = options;
  }

  /**
   * Signs a staff member in.
   * @throws DomainError when the credentials are wrong, a code is missing or the account waits.
   */
  async login(
    email: string,
    password: string,
    second: Pick<Proof, 'totp' | 'recoveryCode'>,
  ): Promise<{ tokens: Tokens; staff: StaffUser; mustEnrollTotp: boolean }> {
    const { staff: repository, hasher, clock, settings, audit } = this.#deps;
    const staff = await repository.findByEmail(email.trim().toLowerCase());
    if (!staff?.passwordHash || !staff.active) {
      // Same work as for a real account, so the answer time tells nothing
      this.#decoyHash ??= hasher.hash(randomToken());
      await hasher.verify(await this.#decoyHash, password);
      throw wrongCredentials();
    }
    await this.#assertNotLocked(staff);
    if (!(await hasher.verify(staff.passwordHash, password))) {
      await this.#recordFailure(staff);
      throw wrongCredentials();
    }
    if (staff.totpEnabledAt) {
      if (!second.totp && !second.recoveryCode) {
        throw new DomainError('unauthenticated', 'A second factor is needed', {
          reason: 'totp_required',
        });
      }
      if (!(await this.#checkSecondFactor(staff, second))) {
        await this.#recordFailure(staff);
        throw wrongCredentials();
      }
    }
    const now = clock.now();
    await repository.update(
      staff.id,
      { failedLogins: 0, lockedUntil: null, lastLoginAt: now },
      now,
    );
    const tokens = await this.#openSession({ staffId: staff.id }, staff.language);
    await audit.record({ kind: 'staff', id: staff.id, label: staff.name }, 'staff.signed_in');
    const { staffTotpRequired } = await settings.current();
    return { tokens, staff, mustEnrollTotp: staffTotpRequired && !staff.totpEnabledAt };
  }

  /**
   * Proves the identity of a signed-in staff member again.
   * @throws DomainError when the proof is wrong or missing.
   */
  async stepUp(
    principal: StaffPrincipal,
    proof: Proof,
  ): Promise<{ accessToken: string; expiresAt: Date }> {
    const { staff: repository, hasher, sessions, tokens, clock, audit } = this.#deps;
    const staff = await repository.find(principal.id);
    if (!staff?.active || !principal.sessionId) throw signInAgain();
    await this.#assertNotLocked(staff);
    const valid = staff.totpEnabledAt
      ? await this.#checkSecondFactor(staff, proof)
      : Boolean(proof.password && staff.passwordHash) &&
        (await hasher.verify(staff.passwordHash!, proof.password!));
    if (!valid) {
      await this.#recordFailure(staff);
      throw new DomainError('forbidden', 'The proof of identity is not valid', {
        reason: staff.totpEnabledAt ? 'totp_required' : 'password_required',
      });
    }
    const now = clock.now();
    await repository.update(staff.id, { failedLogins: 0, lockedUntil: null }, now);
    await sessions.setAuthTime(principal.sessionId, now);
    await audit.record(auditActor(principal), 'staff.stepped_up');
    const { token, expiresAt } = await tokens.issue({
      sub: staff.id,
      kind: 'staff',
      lang: staff.language,
      sid: principal.sessionId,
      authTime: Math.floor(now.getTime() / 1000),
    });
    return { accessToken: token, expiresAt };
  }

  /**
   * Checks that the last proof of identity is recent enough for a destructive action.
   * @throws DomainError asking for a step-up otherwise.
   */
  async assertStepUp(principal: StaffPrincipal): Promise<void> {
    const { stepUpMinutes } = await this.#deps.settings.current();
    const age = this.#deps.clock.now().getTime() / 1000 - principal.authTime;
    if (age <= stepUpMinutes * 60) return;
    const staff = await this.#deps.staff.find(principal.id);
    throw new DomainError('step_up_required', 'Prove your identity again to go on', {
      reason: staff?.totpEnabledAt ? 'totp_required' : 'password_required',
    });
  }

  /** Opens the session of a customer the host app has identified. */
  openCustomerSession(customerId: ID, language: string): Promise<Tokens> {
    return this.#openSession({ customerId }, language);
  }

  /**
   * Exchanges a refresh token for new tokens. Each one works once: a later reuse closes the session.
   * @throws DomainError when the session is over.
   */
  async refresh(refreshToken: string): Promise<Tokens> {
    const { sessions, tx, clock } = this.#deps;
    const now = clock.now();
    const outcome = await tx.withinTx(async (): Promise<Session | null> => {
      const session = await sessions.lockByTokenHash(tokenHash(refreshToken));
      if (!session || session.revokedAt || session.expiresAt <= now) return null;
      if (session.replacedAt && now.getTime() - session.replacedAt.getTime() > REUSE_GRACE_MS) {
        await sessions.revokeFamily(session.familyId, now);
        return null;
      }
      if (!session.replacedAt) await sessions.markReplaced(session.id, now);
      return session;
    });
    if (!outcome) throw signInAgain();
    const { language } = await this.#activeOwner(outcome);
    return this.#issue(
      {
        ...outcome,
        id: newId(),
        replacedAt: null,
        expiresAt: new Date(now.getTime() + this.#sessionDays(outcome) * DAY_MS),
      },
      language,
    );
  }

  /** Closes the session of a refresh token. An unknown token is ignored. */
  async revoke(refreshToken: string): Promise<void> {
    const { sessions, tx, clock } = this.#deps;
    await tx.withinTx(async () => {
      const session = await sessions.lockByTokenHash(tokenHash(refreshToken));
      if (session) await sessions.revokeFamily(session.familyId, clock.now());
    });
  }

  /**
   * Finds who an access token belongs to. The account and the session are read again each time,
   * so a deactivation or a sign-out applies at once.
   * @throws DomainError when the token or the session is not valid any more.
   */
  async authenticate(accessToken: string): Promise<Principal> {
    const { tokens, staff, customers, sessions, clock } = this.#deps;
    const claims = await tokens.verify(accessToken);
    if (!claims) throw signInAgain();
    if (claims.kind === 'visitor') {
      return { kind: 'visitor', id: claims.sub, language: claims.lang };
    }
    if (!claims.sid) throw signInAgain();
    const isOpen = sessions.isFamilyOpen(claims.sid, clock.now());
    if (claims.kind === 'customer') {
      const [open, customer] = await Promise.all([isOpen, customers.find(claims.sub)]);
      if (!open || !customer) throw signInAgain();
      return {
        kind: 'customer',
        id: customer.id,
        externalId: customer.externalId,
        email: customer.email,
        name: customer.name,
        attributes: customer.attributes,
        language: customer.language,
        sessionId: claims.sid,
      };
    }
    const [open, user] = await Promise.all([isOpen, staff.find(claims.sub)]);
    if (!open || !user?.active) throw signInAgain();
    return {
      kind: 'staff',
      id: user.id,
      role: user.role,
      email: user.email,
      name: user.name,
      language: user.language,
      authTime: claims.authTime,
      sessionId: claims.sid,
    };
  }

  /**
   * Finds the API key behind a secret.
   * @throws DomainError when it is unknown, revoked or expired.
   */
  async authenticateKey(secret: string): Promise<Principal> {
    const { apiKeys, clock, settings } = this.#deps;
    const now = clock.now();
    const key = await apiKeys.findByHash(tokenHash(secret));
    if (!key || key.revokedAt || (key.expiresAt && key.expiresAt <= now)) {
      throw new DomainError('unauthenticated', 'The API key is not valid');
    }
    if (!key.lastUsedAt || now.getTime() - key.lastUsedAt.getTime() >= KEY_TOUCH_MS) {
      await apiKeys.touch(key.id, now);
    }
    const { defaultLanguage } = await settings.current();
    return {
      kind: 'api_key',
      id: key.id,
      name: key.name,
      scopes: key.scopes,
      language: defaultLanguage,
    };
  }

  /** Creates an API key. Its secret is returned once and only its hash is stored. */
  async createKey(
    principal: StaffPrincipal,
    input: { name: string; scopes: ApiScope[]; expiresAt: Date | null },
  ): Promise<{ key: ApiKey; secret: string }> {
    const { apiKeys, audit, clock } = this.#deps;
    const secret = randomToken('esk_');
    const id = newId();
    const prefix = secret.slice(0, 12);
    await apiKeys.insert(
      { ...input, id, prefix, keyHash: tokenHash(secret), createdBy: principal.id },
      clock.now(),
    );
    await audit.record(auditActor(principal), 'api_key.created', { kind: 'api_key', id }, input);
    return { key: (await apiKeys.find(id))!, secret };
  }

  listKeys(): Promise<ApiKey[]> {
    return this.#deps.apiKeys.list();
  }

  /** Revokes an API key at once. @throws DomainError when it is unknown or already revoked. */
  async revokeKey(principal: StaffPrincipal, id: ID): Promise<void> {
    if (!(await this.#deps.apiKeys.revoke(id, this.#deps.clock.now()))) throw notFound('API key');
    await this.#deps.audit.record(auditActor(principal), 'api_key.revoked', {
      kind: 'api_key',
      id,
    });
  }

  /**
   * Accepts a setup or invitation link and signs the person in.
   * @throws DomainError when the link is used or expired, or the password too weak.
   */
  async acceptInvitation(
    token: string,
    input: { name: string; password: string; email?: string | undefined; language: string },
  ): Promise<{ tokens: Tokens; staff: StaffUser }> {
    const { oneTimeTokens, staff, hasher, tx, clock, audit } = this.#deps;
    this.#assertPassword(input.password);
    const passwordHash = await hasher.hash(input.password);
    const now = clock.now();
    const user = await tx.withinTx(async () => {
      const link = await oneTimeTokens.consume(tokenHash(token), now);
      if (!link) throw conflict('This link was already used or has expired', 'link_expired');
      let id = link.staffId;
      if (link.purpose === 'setup') {
        // Two people following two setup links must not both become the first admin
        if ((await staff.countActiveAdmins()) > 0) throw conflict('The setup is already done');
        if (!input.email) throw invalid('email', 'An email is needed');
        id = newId();
        await staff.insert(
          {
            id,
            email: input.email.trim().toLowerCase(),
            name: input.name,
            role: 'admin',
            language: input.language,
            passwordHash,
          },
          now,
        );
      } else {
        const existing = id ? await staff.lock(id) : null;
        if (!id || !existing?.active) throw conflict('This invitation is no longer valid');
        await staff.update(
          id,
          {
            name: input.name,
            language: input.language,
            passwordHash,
            passwordChangedAt: now,
            failedLogins: 0,
            lockedUntil: null,
          },
          now,
        );
        await this.#deps.sessions.revokeAllOfStaff(id, now);
      }
      return (await staff.find(id))!;
    });
    await audit.record({ kind: 'staff', id: user.id, label: user.name }, 'staff.joined', {
      kind: 'staff',
      id: user.id,
    });
    return { tokens: await this.#openSession({ staffId: user.id }, user.language), staff: user };
  }

  /** Changes the password of a staff member and closes their other sessions. */
  async changePassword(principal: StaffPrincipal, current: string, next: string): Promise<void> {
    const { staff, hasher, sessions, tx, clock, audit } = this.#deps;
    const user = await staff.find(principal.id);
    if (user) await this.#assertNotLocked(user);
    if (!user?.passwordHash || !(await hasher.verify(user.passwordHash, current))) {
      if (user) await this.#recordFailure(user);
      throw invalid('currentPassword', 'The current password is not right');
    }
    this.#assertPassword(next);
    const passwordHash = await hasher.hash(next);
    const now = clock.now();
    await tx.withinTx(async () => {
      await staff.update(user.id, { passwordHash, passwordChangedAt: now }, now);
      await sessions.revokeAllOfStaff(user.id, now, principal.sessionId);
      await audit.record(auditActor(principal), 'staff.password_changed');
    });
  }

  /** Prepares a second factor. It is asked for only once a first code has confirmed it. */
  async startTotp(principal: StaffPrincipal): Promise<{ secret: string; url: string }> {
    const { staff, box, settings, clock } = this.#deps;
    await this.assertStepUp(principal);
    const user = await staff.find(principal.id);
    if (user?.totpEnabledAt) throw conflict('Two-factor sign-in is already on');
    const secret = randomBytes(20);
    const sealed = box.seal(secret, `${TOTP_CONTEXT}:${principal.id}`);
    await staff.update(
      principal.id,
      { totpSecretEncrypted: sealed, totpLastStep: null },
      clock.now(),
    );
    const encoded = base32(secret);
    const issuer = encodeURIComponent((await settings.current()).instanceName);
    return {
      secret: encoded,
      url: `otpauth://totp/${issuer}:${encodeURIComponent(principal.email)}?secret=${encoded}&issuer=${issuer}`,
    };
  }

  /** Turns the second factor on after a first valid code, and gives the recovery codes once. */
  async confirmTotp(principal: StaffPrincipal, code: string): Promise<string[]> {
    const { staff, tx, clock, audit } = this.#deps;
    const user = await staff.find(principal.id);
    if (!user?.totpSecretEncrypted || user.totpEnabledAt) throw conflict('No setup is in progress');
    if (!(await this.#useTotp(user, code))) throw invalid('code', 'The code is not right');
    const codes = Array.from({ length: 10 }, () => randomBytes(8).toString('hex'));
    const now = clock.now();
    await tx.withinTx(async () => {
      await staff.update(user.id, { totpEnabledAt: now }, now);
      await staff.replaceRecoveryCodes(user.id, codes.map(tokenHash), now);
      await audit.record(auditActor(principal), 'staff.totp_enabled');
    });
    return codes;
  }

  /** Turns the second factor off, which needs a recent proof of identity. */
  async disableTotp(principal: StaffPrincipal): Promise<void> {
    const { staff, tx, clock, audit, settings } = this.#deps;
    await this.assertStepUp(principal);
    if ((await settings.current()).staffTotpRequired) {
      throw forbidden('Two-factor sign-in is required on this installation');
    }
    const now = clock.now();
    await tx.withinTx(async () => {
      await staff.update(principal.id, { totpEnabledAt: null, totpSecretEncrypted: null }, now);
      await staff.replaceRecoveryCodes(principal.id, [], now);
      await audit.record(auditActor(principal), 'staff.totp_disabled');
    });
  }

  /** Tells whether the staff member still has to set up a required second factor. */
  async mustEnrollTotp(principal: StaffPrincipal): Promise<boolean> {
    if (!(await this.#deps.settings.current()).staffTotpRequired) return false;
    return !(await this.#deps.staff.find(principal.id))?.totpEnabledAt;
  }

  async #openSession(
    owner: { staffId: ID } | { customerId: ID },
    language: string,
  ): Promise<Tokens> {
    const now = this.#deps.clock.now();
    const id = newId();
    const session = { staffId: null, customerId: null, ...owner };
    return this.#issue(
      {
        ...session,
        id,
        familyId: id,
        signedInAt: now,
        authTime: now,
        expiresAt: new Date(now.getTime() + this.#sessionDays(session) * DAY_MS),
        replacedAt: null,
        revokedAt: null,
      },
      language,
    );
  }

  async #issue(session: Session, language: string): Promise<Tokens> {
    const { sessions, tokens, clock } = this.#deps;
    const refreshToken = randomToken();
    await sessions.insert({ ...session, refreshTokenHash: tokenHash(refreshToken) }, clock.now());
    const { token, expiresAt } = await tokens.issue({
      sub: (session.staffId ?? session.customerId)!,
      kind: session.staffId ? 'staff' : 'customer',
      lang: language,
      sid: session.familyId,
      authTime: Math.floor(session.authTime.getTime() / 1000),
    });
    return {
      accessToken: token,
      accessTokenExpiresAt: expiresAt,
      refreshToken,
      refreshTokenExpiresAt: session.expiresAt,
    };
  }

  /** Reads the owner of a session. @throws DomainError when the account is gone or inactive. */
  async #activeOwner(session: Session): Promise<{ language: string }> {
    if (session.customerId) {
      const customer = await this.#deps.customers.find(session.customerId);
      if (customer) return customer;
    } else if (session.staffId) {
      const staff = await this.#deps.staff.find(session.staffId);
      if (staff?.active) return staff;
    }
    throw signInAgain();
  }

  async #assertNotLocked(staff: StaffUser): Promise<void> {
    const now = this.#deps.clock.now();
    if (staff.lockedUntil && staff.lockedUntil > now) {
      const seconds = Math.ceil((staff.lockedUntil.getTime() - now.getTime()) / 1000);
      throw new DomainError('rate_limited', 'Too many attempts: wait before the next one', {
        retryAfter: seconds,
      });
    }
  }

  async #recordFailure(staff: StaffUser): Promise<void> {
    const { staff: repository, tx, clock, audit } = this.#deps;
    const now = clock.now();
    await tx.withinTx(async () => {
      const current = await repository.lock(staff.id);
      const failures = (current?.failedLogins ?? 0) + 1;
      const extra = failures - this.#options.freeAttempts;
      // 1, 2, 4… minutes, one hour at most: a real person is never locked out for long
      const lockedUntil =
        extra >= 0 ? new Date(now.getTime() + Math.min(60_000 * 2 ** extra, 3_600_000)) : null;
      await repository.update(staff.id, { failedLogins: failures, lockedUntil }, now);
      await audit.record({ kind: 'staff', id: staff.id, label: staff.name }, 'staff.proof_failed');
    });
  }

  async #checkSecondFactor(staff: StaffUser, proof: Proof): Promise<boolean> {
    const now = this.#deps.clock.now();
    if (proof.totp) return this.#useTotp(staff, proof.totp);
    if (!proof.recoveryCode) return false;
    const code = proof.recoveryCode.trim().toLowerCase();
    return this.#deps.staff.useRecoveryCode(staff.id, tokenHash(code), now);
  }

  /** Checks a one-time code and uses it up: someone who saw it cannot sign in with it. */
  async #useTotp(staff: StaffUser, code: string): Promise<boolean> {
    const now = this.#deps.clock.now();
    const step = matchTotp(this.#totpSecret(staff), code, now);
    return step !== null && this.#deps.staff.useTotpStep(staff.id, step, now);
  }

  #sessionDays(session: { staffId: ID | null }): number {
    return session.staffId ? this.#options.staffSessionDays : this.#options.customerSessionDays;
  }

  /** Checks the length of a new password. @throws DomainError when it is too short. */
  #assertPassword(password: string): void {
    const { passwordMinLength } = this.#options;
    if (password.length < passwordMinLength) {
      throw invalid('password', `The password needs at least ${passwordMinLength} characters`);
    }
  }

  #totpSecret(staff: StaffUser): Buffer {
    return this.#deps.box.open(staff.totpSecretEncrypted!, `${TOTP_CONTEXT}:${staff.id}`);
  }
}

/** Same answer for an unknown email and a wrong password. */
function wrongCredentials(): DomainError {
  return new DomainError('unauthenticated', 'The email, the password or the code is not right', {
    reason: 'wrong_credentials',
  });
}

/** Tells the client that its session is over. */
function signInAgain(): DomainError {
  return new DomainError('unauthenticated', 'The session is over: sign in again');
}
