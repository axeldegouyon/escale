import type { Insertable } from 'kysely';
import type { ID } from '../../domain/ids.ts';
import { decodeCursor, toPage, type Page, type PageRequest } from '../../domain/page.ts';
import type {
  AuditEntry,
  AuditFilter,
  AuditLog,
  CounterRepository,
  SettingsRepository,
  ToolCallEntry,
  ToolCallFilter,
  ToolCallView,
} from '../../domain/ports/admin.ts';
import type { Clock } from '../../domain/ports/platform.ts';
import type {
  EmailSettings,
  HostSettings,
  Settings,
  ThemeSettings,
} from '../../domain/settings.ts';
import { jsonb, type Database } from './database.ts';
import type { DB } from './db.d.ts';

type SettingsTable = 'settings' | 'emailSettings' | 'hostSettings' | 'themeSettings';

/** Drops the columns that say who saved a settings row, and when. */
function withoutBookkeeping<T extends { id: unknown; updatedBy: unknown; updatedAt: unknown }>(
  row: T,
): Omit<T, 'id' | 'updatedBy' | 'updatedAt'> {
  const { id: _id, updatedBy: _by, updatedAt: _at, ...settings } = row;
  return settings;
}

export class PgSettingsRepository implements SettingsRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async ensure(
    initial: { publicBaseUrl: string | null; corsAllowedOrigins: string[] },
    now: Date,
  ): Promise<void> {
    await this.#database.db
      .insertInto('settings')
      .values({ ...initial, captchaProvider: 'none', updatedAt: now })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
    await this.#database.db
      .insertInto('emailSettings')
      .values({ smtpTls: 'starttls', updatedAt: now })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
    await this.#database.db
      .insertInto('hostSettings')
      .values({ tokenAlgorithm: 'HS256', customerAttributeSchema: jsonb([]), updatedAt: now })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
    await this.#database.db
      .insertInto('themeSettings')
      .values({ colors: jsonb({}), defaultMode: 'system', updatedAt: now })
      .onConflict((conflict) => conflict.doNothing())
      .execute();
  }

  async general(): Promise<Settings> {
    const query = this.#database.db.selectFrom('settings').selectAll();
    return withoutBookkeeping(await query.executeTakeFirstOrThrow());
  }

  async email(): Promise<EmailSettings> {
    const query = this.#database.db.selectFrom('emailSettings').selectAll();
    return withoutBookkeeping(await query.executeTakeFirstOrThrow());
  }

  async host(): Promise<HostSettings> {
    const query = this.#database.db.selectFrom('hostSettings').selectAll();
    return withoutBookkeeping(await query.executeTakeFirstOrThrow());
  }

  async theme(): Promise<ThemeSettings> {
    const query = this.#database.db.selectFrom('themeSettings').selectAll();
    return withoutBookkeeping(await query.executeTakeFirstOrThrow());
  }

  updateGeneral(changes: Partial<Settings>, staffId: ID | null, now: Date): Promise<void> {
    return this.#update('settings', changes, staffId, now);
  }

  updateEmail(changes: Partial<EmailSettings>, staffId: ID | null, now: Date): Promise<void> {
    const { dnsCheck, ...values } = changes;
    return this.#update(
      'emailSettings',
      { ...values, ...(dnsCheck === undefined ? {} : { dnsCheck: jsonb(dnsCheck) }) },
      staffId,
      now,
    );
  }

  updateHost(changes: Partial<HostSettings>, staffId: ID | null, now: Date): Promise<void> {
    const { customerAttributeSchema: schema, ...values } = changes;
    return this.#update(
      'hostSettings',
      { ...values, ...(schema === undefined ? {} : { customerAttributeSchema: jsonb(schema) }) },
      staffId,
      now,
    );
  }

  updateTheme(changes: Partial<ThemeSettings>, staffId: ID | null, now: Date): Promise<void> {
    const { colors, ...values } = changes;
    return this.#update(
      'themeSettings',
      { ...values, ...(colors === undefined ? {} : { colors: jsonb(colors) }) },
      staffId,
      now,
    );
  }

  async #update(
    table: SettingsTable,
    values: object,
    staffId: ID | null,
    now: Date,
  ): Promise<void> {
    await this.#database.db
      .updateTable(table as 'settings')
      .set({ ...values, updatedBy: staffId, updatedAt: now })
      .execute();
  }
}

export class PgAuditLog implements AuditLog {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async append(entry: AuditEntry): Promise<void> {
    const values: Insertable<DB['auditLog']> = { ...entry, changes: jsonb(entry.changes) };
    await this.#database.db.insertInto('auditLog').values(values).execute();
  }

  async appendToolCall(entry: ToolCallEntry): Promise<void> {
    await this.#database.db
      .insertInto('toolCalls')
      .values({ ...entry, argumentsRedacted: jsonb(entry.argumentsRedacted) })
      .execute();
  }

  async list(filter: AuditFilter, page: PageRequest): Promise<Page<AuditEntry>> {
    let select = this.#database.db.selectFrom('auditLog').selectAll();
    if (filter.actorId) select = select.where('actorId', '=', filter.actorId);
    if (filter.action) select = select.where('action', '=', filter.action);
    if (filter.targetId) select = select.where('targetId', '=', filter.targetId);
    if (page.cursor) select = select.where('id', '<', decodeCursor(page.cursor, 1)[0]!);
    const rows = await select
      .orderBy('id', 'desc')
      .limit(page.limit + 1)
      .execute();
    return toPage(rows as AuditEntry[], page.limit, (row) => [row.id]);
  }

  async listToolCalls(filter: ToolCallFilter, page: PageRequest): Promise<Page<ToolCallView>> {
    let select = this.#database.db
      .selectFrom('toolCalls')
      .innerJoin('toolVersions', 'toolVersions.id', 'toolCalls.toolVersionId')
      .innerJoin('tools', 'tools.id', 'toolVersions.toolId')
      .selectAll('toolCalls')
      .select(['tools.name as toolName', 'toolVersions.version as toolVersion']);
    if (filter.customerId) {
      select = select
        .where('principalKind', '=', 'customer')
        .where('principalId', '=', filter.customerId);
    }
    if (filter.toolName) select = select.where('tools.name', '=', filter.toolName);
    if (filter.outcome) select = select.where('outcome', '=', filter.outcome);
    if (filter.runIds) select = select.where('runId', 'in', filter.runIds);
    if (page.cursor) select = select.where('toolCalls.id', '<', decodeCursor(page.cursor, 1)[0]!);
    const rows = await select
      .orderBy('toolCalls.id', 'desc')
      .limit(page.limit + 1)
      .execute();
    return toPage(rows as ToolCallView[], page.limit, (row) => [row.id]);
  }
}

export class PgCounterRepository implements CounterRepository {
  readonly #database: Database;
  readonly #clock: Clock;

  constructor(database: Database, clock: Clock) {
    this.#database = database;
    this.#clock = clock;
  }

  async add(metric: string, dimension: string, value = 1): Promise<void> {
    await this.#database.db
      .insertInto('reportCounters')
      .values({ day: dayOf(this.#clock.now()), metric, dimension, value })
      .onConflict((conflict) =>
        conflict
          .columns(['day', 'metric', 'dimension'])
          .doUpdateSet((eb) => ({ value: eb('reportCounters.value', '+', value) })),
      )
      .execute();
  }

  async oncePerMonth(metric: string, dimension: string): Promise<boolean> {
    const day = `${dayOf(this.#clock.now()).slice(0, 7)}-01`;
    const inserted = await this.#database.db
      .insertInto('reportCounters')
      .values({ day, metric, dimension, value: 1 })
      .onConflict((conflict) => conflict.doNothing())
      .returning('day')
      .executeTakeFirst();
    return inserted !== undefined;
  }

  sum(metric: string, from: string, to: string): Promise<{ dimension: string; value: number }[]> {
    return this.#database.db
      .selectFrom('reportCounters')
      .select((eb) => ['dimension', eb.cast<number>(eb.fn.sum('value'), 'bigint').as('value')])
      .where('metric', '=', metric)
      .where('day', '>=', from)
      .where('day', '<=', to)
      .groupBy('dimension')
      .execute();
  }
}

/** Day of a time, in UTC, as the counters store it. */
export function dayOf(time: Date): string {
  return time.toISOString().slice(0, 10);
}
