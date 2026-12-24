import { conflict, notFound } from '../../domain/errors.ts';
import { newId, type ID } from '../../domain/ids.ts';
import type {
  OneTimeTokenRepository,
  SessionRepository,
  StaffRepository,
  StaffUser,
} from '../../domain/ports/identity.ts';
import type { Clock, UnitOfWork } from '../../domain/ports/platform.ts';
import type { Role, StaffPrincipal } from '../../domain/principal.ts';
import type { SettingsReader } from '../admin/settings-reader.ts';
import { auditActor, diffOf, type AuditService } from '../tools/audit-service.ts';
import { randomToken, tokenHash } from './tokens.ts';

const SETUP_HOURS = 24;

/** A link that works once. Without a public address, the token alone is given. */
export interface OneTimeLink {
  token: string;
  url: string | null;
  expiresAt: Date;
}

export interface StaffOptions {
  /** Days an invitation link stays valid. */
  invitationDays: number;
}

interface Dependencies {
  staff: StaffRepository;
  sessions: SessionRepository;
  oneTimeTokens: OneTimeTokenRepository;
  settings: SettingsReader;
  audit: AuditService;
  tx: UnitOfWork;
  clock: Clock;
}

/** Manages the accounts of administrators and support staff. */
export class StaffService {
  readonly #deps: Dependencies;
  readonly #options: StaffOptions;

  constructor(dependencies: Dependencies, options: StaffOptions) {
    this.#deps = dependencies;
    this.#options = options;
  }

  list(): Promise<StaffUser[]> {
    return this.#deps.staff.list();
  }

  find(id: ID): Promise<StaffUser | null> {
    return this.#deps.staff.find(id);
  }

  /** Creates the link of the first admin. @returns `null` once an admin exists. */
  async createSetupLink(): Promise<OneTimeLink | null> {
    const { staff, oneTimeTokens, clock, tx } = this.#deps;
    if ((await staff.countActiveAdmins()) > 0) return null;
    const now = clock.now();
    const expiresAt = new Date(now.getTime() + SETUP_HOURS * 3_600_000);
    const token = randomToken();
    await tx.withinTx(async () => {
      await oneTimeTokens.cancel('setup', null, now);
      await oneTimeTokens.insert(
        { purpose: 'setup', staffId: null, hash: tokenHash(token), expiresAt },
        now,
      );
    });
    return { token, url: await this.#url('setup', token), expiresAt };
  }

  /**
   * Creates an account and its invitation link.
   * @throws DomainError when the email already has an account.
   */
  async create(
    principal: StaffPrincipal,
    input: { email: string; name: string; role: Role; language: string },
  ): Promise<{ staff: StaffUser; invitation: OneTimeLink }> {
    const { staff, audit, tx, clock } = this.#deps;
    const email = input.email.trim().toLowerCase();
    if (await staff.findByEmail(email)) throw conflict('This email already has an account');
    const id = newId();
    return tx.withinTx(async () => {
      await staff.insert({ ...input, email, id, passwordHash: null }, clock.now());
      await audit.record(
        auditActor(principal),
        'staff.created',
        { kind: 'staff', id },
        {
          role: input.role,
        },
      );
      return { staff: (await staff.find(id))!, invitation: await this.#invite(id) };
    });
  }

  /** Creates a new link for an account, which also lets its owner choose a new password. */
  async createInvitation(principal: StaffPrincipal, id: ID): Promise<OneTimeLink> {
    const user = await this.#deps.staff.find(id);
    if (!user?.active) throw notFound('Staff member');
    await this.#deps.audit.record(auditActor(principal), 'staff.invited', { kind: 'staff', id });
    return this.#invite(id);
  }

  /**
   * Changes the name, the role or the state of an account. A deactivation closes its sessions.
   * @throws DomainError when the change would leave the installation without an admin.
   */
  async update(
    principal: StaffPrincipal,
    id: ID,
    changes: { name?: string; role?: Role; active?: boolean },
  ): Promise<StaffUser> {
    const { staff, sessions, audit, tx, clock } = this.#deps;
    const now = clock.now();
    return tx.withinTx(async () => {
      const user = await staff.lock(id);
      if (!user) throw notFound('Staff member');
      const losesAdmin =
        user.role === 'admin' &&
        user.active &&
        (changes.role === 'support' || changes.active === false);
      if (losesAdmin && id === principal.id) throw conflict('You cannot remove your own rights');
      await staff.update(id, changes, now);
      if (losesAdmin && (await staff.countActiveAdmins()) === 0) {
        throw conflict('The installation needs at least one admin');
      }
      if (changes.active === false || changes.role) await sessions.revokeAllOfStaff(id, now);
      await audit.record(
        auditActor(principal),
        'staff.updated',
        { kind: 'staff', id },
        diffOf({ ...user }, changes),
      );
      return (await staff.find(id))!;
    });
  }

  async #invite(staffId: ID): Promise<OneTimeLink> {
    const { oneTimeTokens, clock, tx } = this.#deps;
    const now = clock.now();
    const expiresAt = new Date(now.getTime() + this.#options.invitationDays * 86_400_000);
    const token = randomToken();
    await tx.withinTx(async () => {
      await oneTimeTokens.cancel('invitation', staffId, now);
      await oneTimeTokens.insert(
        { purpose: 'invitation', staffId, hash: tokenHash(token), expiresAt },
        now,
      );
    });
    return { token, url: await this.#url('invitation', token), expiresAt };
  }

  async #url(kind: 'setup' | 'invitation', token: string): Promise<string | null> {
    const { publicBaseUrl } = await this.#deps.settings.current();
    // After the #, the token never reaches a web server log
    return publicBaseUrl ? `${publicBaseUrl}/admin/#/${kind}?token=${token}` : null;
  }
}
