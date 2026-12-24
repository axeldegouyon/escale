import { sql } from 'kysely';
import { newId, type ID } from '../../domain/ids.ts';
import { decodeCursor, toPage, type Page, type PageRequest } from '../../domain/page.ts';
import type {
  ApiKey,
  ApiKeyRepository,
  Customer,
  CustomerRepository,
  OneTimeTokenRepository,
  Session,
  SessionRepository,
  StaffRepository,
  StaffUser,
} from '../../domain/ports/identity.ts';
import { jsonb, type Database } from './database.ts';
import { likePattern } from './like.ts';

export class PgStaffRepository implements StaffRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async find(id: ID): Promise<StaffUser | null> {
    const row = await this.#database.db
      .selectFrom('staffUsers')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ?? null;
  }

  async lock(id: ID): Promise<StaffUser | null> {
    const row = await this.#database.db
      .selectFrom('staffUsers')
      .selectAll()
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    return row ?? null;
  }

  async findByEmail(email: string): Promise<StaffUser | null> {
    const row = await this.#database.db
      .selectFrom('staffUsers')
      .selectAll()
      .where('email', '=', email)
      .executeTakeFirst();
    return row ?? null;
  }

  list(): Promise<StaffUser[]> {
    return this.#database.db.selectFrom('staffUsers').selectAll().orderBy('name').execute();
  }

  async countActiveAdmins(): Promise<number> {
    const { count } = await this.#database.db
      .selectFrom('staffUsers')
      .select((eb) => eb.fn.countAll<number>().as('count'))
      .where('role', '=', 'admin')
      .where('active', '=', true)
      .where('passwordHash', 'is not', null)
      .executeTakeFirstOrThrow();
    return count;
  }

  async insert(
    staff: Pick<StaffUser, 'id' | 'email' | 'name' | 'role' | 'language' | 'passwordHash'>,
    now: Date,
  ): Promise<void> {
    await this.#database.db
      .insertInto('staffUsers')
      .values({ ...staff, createdAt: now, updatedAt: now })
      .execute();
  }

  async update(
    id: ID,
    changes: Partial<Omit<StaffUser, 'id' | 'createdAt'>>,
    now: Date,
  ): Promise<void> {
    await this.#database.db
      .updateTable('staffUsers')
      .set({ ...changes, updatedAt: now })
      .where('id', '=', id)
      .execute();
  }

  async replaceRecoveryCodes(staffId: ID, hashes: Buffer[], now: Date): Promise<void> {
    await this.#database.db
      .deleteFrom('staffRecoveryCodes')
      .where('staffId', '=', staffId)
      .execute();
    if (hashes.length === 0) return;
    await this.#database.db
      .insertInto('staffRecoveryCodes')
      .values(hashes.map((codeHash) => ({ id: newId(), staffId, codeHash, createdAt: now })))
      .execute();
  }

  async useRecoveryCode(staffId: ID, hash: Buffer, now: Date): Promise<boolean> {
    const result = await this.#database.db
      .updateTable('staffRecoveryCodes')
      .set({ usedAt: now })
      .where('staffId', '=', staffId)
      .where('codeHash', '=', hash)
      .where('usedAt', 'is', null)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  async useTotpStep(staffId: ID, step: number, now: Date): Promise<boolean> {
    const result = await this.#database.db
      .updateTable('staffUsers')
      .set({ totpLastStep: step, updatedAt: now })
      .where('id', '=', staffId)
      .where((eb) => eb.or([eb('totpLastStep', 'is', null), eb('totpLastStep', '<', step)]))
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }
}

export class PgCustomerRepository implements CustomerRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async find(id: ID): Promise<Customer | null> {
    const row = await this.#database.db
      .selectFrom('customers')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ?? null;
  }

  async findByExternalId(externalId: string): Promise<Customer | null> {
    const row = await this.#database.db
      .selectFrom('customers')
      .selectAll()
      .where('externalId', '=', externalId)
      .executeTakeFirst();
    return row ?? null;
  }

  async search(query: string | undefined, page: PageRequest): Promise<Page<Customer>> {
    let select = this.#database.db.selectFrom('customers').selectAll();
    if (query) {
      const pattern = likePattern(query);
      select = select.where((eb) =>
        eb.or([
          eb('externalId', '=', query),
          eb('name', 'ilike', pattern),
          eb(sql<string>`email::text`, 'ilike', pattern),
        ]),
      );
    }
    if (page.cursor) select = select.where('id', '<', decodeCursor(page.cursor, 1)[0]!);
    const rows = await select
      .orderBy('id', 'desc')
      .limit(page.limit + 1)
      .execute();
    return toPage(rows, page.limit, (row) => [row.id]);
  }

  async upsert(
    customer: Pick<Customer, 'externalId' | 'email' | 'name' | 'language' | 'attributes'>,
    now: Date,
  ): Promise<Customer> {
    const values = { ...customer, attributes: jsonb(customer.attributes) };
    return this.#database.db
      .insertInto('customers')
      .values({ ...values, id: newId(), createdAt: now, updatedAt: now, lastSeenAt: now })
      .onConflict((conflict) =>
        conflict.column('externalId').doUpdateSet({ ...values, updatedAt: now, lastSeenAt: now }),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async delete(id: ID): Promise<void> {
    await this.#database.db.deleteFrom('customers').where('id', '=', id).execute();
  }
}

const SESSION_COLUMNS = [
  'id',
  'staffId',
  'customerId',
  'familyId',
  'signedInAt',
  'authTime',
  'expiresAt',
  'replacedAt',
  'revokedAt',
] as const;

export class PgSessionRepository implements SessionRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async insert(session: Session & { refreshTokenHash: Buffer }, now: Date): Promise<void> {
    await this.#database.db
      .insertInto('sessions')
      .values({ ...session, createdAt: now })
      .execute();
  }

  async lockByTokenHash(hash: Buffer): Promise<Session | null> {
    const row = await this.#database.db
      .selectFrom('sessions')
      .select(SESSION_COLUMNS)
      .where('refreshTokenHash', '=', hash)
      .forUpdate()
      .executeTakeFirst();
    return row ?? null;
  }

  async isFamilyOpen(familyId: ID, now: Date): Promise<boolean> {
    const row = await this.#database.db
      .selectFrom('sessions')
      .select('id')
      .where('familyId', '=', familyId)
      .where('revokedAt', 'is', null)
      .where('expiresAt', '>', now)
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  async markReplaced(id: ID, now: Date): Promise<void> {
    await this.#database.db
      .updateTable('sessions')
      .set({ replacedAt: now })
      .where('id', '=', id)
      .execute();
  }

  async revokeFamily(familyId: ID, now: Date): Promise<void> {
    await this.#database.db
      .updateTable('sessions')
      .set({ revokedAt: now })
      .where('familyId', '=', familyId)
      .where('revokedAt', 'is', null)
      .execute();
  }

  async revokeAllOfStaff(staffId: ID, now: Date, exceptFamily?: ID): Promise<void> {
    let update = this.#database.db
      .updateTable('sessions')
      .set({ revokedAt: now })
      .where('staffId', '=', staffId)
      .where('revokedAt', 'is', null);
    if (exceptFamily) update = update.where('familyId', '!=', exceptFamily);
    await update.execute();
  }

  async setAuthTime(familyId: ID, authTime: Date): Promise<void> {
    await this.#database.db
      .updateTable('sessions')
      .set({ authTime })
      .where('familyId', '=', familyId)
      .execute();
  }
}

const KEY_COLUMNS = [
  'id',
  'name',
  'prefix',
  'scopes',
  'expiresAt',
  'lastUsedAt',
  'revokedAt',
  'createdAt',
] as const;

export class PgApiKeyRepository implements ApiKeyRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async insert(
    key: Pick<ApiKey, 'id' | 'name' | 'prefix' | 'scopes' | 'expiresAt'> & {
      keyHash: Buffer;
      createdBy: ID;
    },
    now: Date,
  ): Promise<void> {
    await this.#database.db
      .insertInto('apiKeys')
      .values({ ...key, createdAt: now })
      .execute();
  }

  list(): Promise<ApiKey[]> {
    return this.#database.db
      .selectFrom('apiKeys')
      .select(KEY_COLUMNS)
      .orderBy('id', 'desc')
      .execute();
  }

  async find(id: ID): Promise<ApiKey | null> {
    const row = await this.#database.db
      .selectFrom('apiKeys')
      .select(KEY_COLUMNS)
      .where('id', '=', id)
      .executeTakeFirst();
    return row ?? null;
  }

  async findByHash(hash: Buffer): Promise<ApiKey | null> {
    const row = await this.#database.db
      .selectFrom('apiKeys')
      .select(KEY_COLUMNS)
      .where('keyHash', '=', hash)
      .executeTakeFirst();
    return row ?? null;
  }

  async touch(id: ID, now: Date): Promise<void> {
    await this.#database.db
      .updateTable('apiKeys')
      .set({ lastUsedAt: now })
      .where('id', '=', id)
      .execute();
  }

  async revoke(id: ID, now: Date): Promise<boolean> {
    const result = await this.#database.db
      .updateTable('apiKeys')
      .set({ revokedAt: now })
      .where('id', '=', id)
      .where('revokedAt', 'is', null)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }
}

export class PgOneTimeTokenRepository implements OneTimeTokenRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async insert(
    token: { purpose: 'setup' | 'invitation'; staffId: ID | null; hash: Buffer; expiresAt: Date },
    now: Date,
  ): Promise<void> {
    const { hash, ...values } = token;
    await this.#database.db
      .insertInto('oneTimeTokens')
      .values({ ...values, tokenHash: hash, id: newId(), createdAt: now })
      .execute();
  }

  async consume(
    hash: Buffer,
    now: Date,
  ): Promise<{ purpose: 'setup' | 'invitation'; staffId: ID | null } | null> {
    const row = await this.#database.db
      .updateTable('oneTimeTokens')
      .set({ usedAt: now })
      .where('tokenHash', '=', hash)
      .where('usedAt', 'is', null)
      .where('expiresAt', '>', now)
      .returning(['purpose', 'staffId'])
      .executeTakeFirst();
    return row ?? null;
  }

  async cancel(purpose: 'setup' | 'invitation', staffId: ID | null, now: Date): Promise<void> {
    await this.#database.db
      .updateTable('oneTimeTokens')
      .set({ usedAt: now })
      .where('purpose', '=', purpose)
      .where('staffId', staffId === null ? 'is' : '=', staffId)
      .where('usedAt', 'is', null)
      .execute();
  }
}
