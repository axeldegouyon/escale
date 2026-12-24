import type { ID } from '../ids.ts';
import type { Page, PageRequest } from '../page.ts';
import type { ApiScope, CustomerAttributes, Role } from '../principal.ts';

export interface StaffUser {
  id: ID;
  email: string;
  name: string;
  role: Role;
  language: string;
  passwordHash: string | null;
  active: boolean;
  failedLogins: number;
  lockedUntil: Date | null;
  totpSecretEncrypted: Buffer | null;
  totpEnabledAt: Date | null;
  /** Step of the last one-time code that was accepted. */
  totpLastStep: number | null;
  passwordChangedAt: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface StaffRepository {
  find(id: ID): Promise<StaffUser | null>;
  /** Reads the row and keeps it locked until the end of the transaction. */
  lock(id: ID): Promise<StaffUser | null>;
  findByEmail(email: string): Promise<StaffUser | null>;
  list(): Promise<StaffUser[]>;
  countActiveAdmins(): Promise<number>;
  insert(
    staff: Pick<StaffUser, 'id' | 'email' | 'name' | 'role' | 'language' | 'passwordHash'>,
    now: Date,
  ): Promise<void>;
  update(id: ID, changes: Partial<Omit<StaffUser, 'id' | 'createdAt'>>, now: Date): Promise<void>;
  replaceRecoveryCodes(staffId: ID, hashes: Buffer[], now: Date): Promise<void>;
  /** @returns false when no unused code matches. */
  useRecoveryCode(staffId: ID, hash: Buffer, now: Date): Promise<boolean>;
  /** Uses up a one-time code. @returns false when it, or a later one, was already used. */
  useTotpStep(staffId: ID, step: number, now: Date): Promise<boolean>;
}

export interface Customer {
  id: ID;
  externalId: string;
  email: string | null;
  name: string | null;
  language: string;
  attributes: CustomerAttributes;
  createdAt: Date;
  updatedAt: Date;
  lastSeenAt: Date;
}

export interface CustomerRepository {
  find(id: ID): Promise<Customer | null>;
  findByExternalId(externalId: string): Promise<Customer | null>;
  search(query: string | undefined, page: PageRequest): Promise<Page<Customer>>;
  /** Creates the customer, or updates the one with the same external ID. */
  upsert(
    customer: Pick<Customer, 'externalId' | 'email' | 'name' | 'language' | 'attributes'>,
    now: Date,
  ): Promise<Customer>;
  delete(id: ID): Promise<void>;
}

export interface Session {
  id: ID;
  staffId: ID | null;
  customerId: ID | null;
  familyId: ID;
  signedInAt: Date;
  authTime: Date;
  expiresAt: Date;
  replacedAt: Date | null;
  revokedAt: Date | null;
}

export interface SessionRepository {
  insert(session: Session & { refreshTokenHash: Buffer }, now: Date): Promise<void>;
  lockByTokenHash(hash: Buffer): Promise<Session | null>;
  /** Tells whether at least one session of the family is still open. */
  isFamilyOpen(familyId: ID, now: Date): Promise<boolean>;
  markReplaced(id: ID, now: Date): Promise<void>;
  revokeFamily(familyId: ID, now: Date): Promise<void>;
  revokeAllOfStaff(staffId: ID, now: Date, exceptFamily?: ID): Promise<void>;
  setAuthTime(familyId: ID, authTime: Date): Promise<void>;
}

export interface ApiKey {
  id: ID;
  name: string;
  prefix: string;
  scopes: ApiScope[];
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface ApiKeyRepository {
  insert(
    key: Pick<ApiKey, 'id' | 'name' | 'prefix' | 'scopes' | 'expiresAt'> & {
      keyHash: Buffer;
      createdBy: ID;
    },
    now: Date,
  ): Promise<void>;
  list(): Promise<ApiKey[]>;
  find(id: ID): Promise<ApiKey | null>;
  findByHash(hash: Buffer): Promise<ApiKey | null>;
  touch(id: ID, now: Date): Promise<void>;
  revoke(id: ID, now: Date): Promise<boolean>;
}

export interface OneTimeTokenRepository {
  insert(
    token: { purpose: 'setup' | 'invitation'; staffId: ID | null; hash: Buffer; expiresAt: Date },
    now: Date,
  ): Promise<void>;
  /** Uses a token once. @returns `null` when it is unknown, used or expired. */
  consume(
    hash: Buffer,
    now: Date,
  ): Promise<{ purpose: 'setup' | 'invitation'; staffId: ID | null } | null>;
  /** Cancels the unused tokens of a staff member, or the setup tokens. */
  cancel(purpose: 'setup' | 'invitation', staffId: ID | null, now: Date): Promise<void>;
}

/** What a valid host token says about a customer. */
export interface HostClaims {
  externalId: string;
  email: string | null;
  name: string | null;
  language: string | null;
  /** Every other claim, from which the declared attributes are read. */
  claims: Record<string, unknown>;
}

export interface HostTokenKey {
  algorithm: 'HS256' | 'EdDSA';
  secret: Buffer | null;
  publicKey: string | null;
  issuer: string | null;
  audience: string | null;
}

export interface HostTokenVerifier {
  /** @throws DomainError when the token is expired, badly signed or incomplete. */
  verify(token: string, key: HostTokenKey): Promise<HostClaims>;
}
