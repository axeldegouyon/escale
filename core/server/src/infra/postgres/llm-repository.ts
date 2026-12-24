import type { ID } from '../../domain/ids.ts';
import type {
  LlmConfigRepository,
  LlmUsageRow,
  StoredLlmProvider,
  TaskModel,
} from '../../domain/ports/llm-config.ts';
import type { LlmTask } from '../../domain/ports/llm.ts';
import type { Clock } from '../../domain/ports/platform.ts';
import { dayOf } from './admin-repositories.ts';
import { jsonb, type Database } from './database.ts';

const COUNTED = ['calls', 'failedCalls', 'inputTokens', 'outputTokens', 'costMicros'] as const;

export class PgLlmConfigRepository implements LlmConfigRepository {
  readonly #database: Database;
  readonly #clock: Clock;

  constructor(database: Database, clock: Clock) {
    this.#database = database;
    this.#clock = clock;
  }

  async providers(): Promise<StoredLlmProvider[]> {
    const rows = await this.#database.db
      .selectFrom('llmProviders')
      .selectAll()
      .orderBy('name')
      .execute();
    return rows as StoredLlmProvider[];
  }

  async findProvider(id: ID): Promise<StoredLlmProvider | null> {
    const row = await this.#database.db
      .selectFrom('llmProviders')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return (row as StoredLlmProvider | undefined) ?? null;
  }

  async insertProvider(
    provider: Omit<StoredLlmProvider, 'capabilities' | 'testedAt' | 'createdAt' | 'updatedAt'>,
    now: Date,
  ): Promise<void> {
    await this.#database.db
      .insertInto('llmProviders')
      .values({ ...provider, createdAt: now, updatedAt: now })
      .execute();
  }

  async updateProvider(id: ID, changes: Partial<StoredLlmProvider>, now: Date): Promise<void> {
    const { capabilities, ...values } = changes;
    await this.#database.db
      .updateTable('llmProviders')
      .set({
        ...values,
        ...(capabilities === undefined ? {} : { capabilities: jsonb(capabilities) }),
        updatedAt: now,
      })
      .where('id', '=', id)
      .execute();
  }

  async deleteProvider(id: ID): Promise<void> {
    await this.#database.db.deleteFrom('llmProviders').where('id', '=', id).execute();
  }

  taskModels(): Promise<TaskModel[]> {
    return this.#database.db.selectFrom('llmTaskModels').selectAll().execute();
  }

  async taskModel(task: LlmTask): Promise<TaskModel | null> {
    const row = await this.#database.db
      .selectFrom('llmTaskModels')
      .selectAll()
      .where('task', '=', task)
      .executeTakeFirst();
    return row ?? null;
  }

  async saveTaskModel(model: TaskModel, now: Date): Promise<void> {
    const { task, ...values } = model;
    await this.#database.db
      .insertInto('llmTaskModels')
      .values({ task, ...values, updatedAt: now })
      .onConflict((conflict) => conflict.column('task').doUpdateSet({ ...values, updatedAt: now }))
      .execute();
  }

  async deleteTaskModel(task: LlmTask): Promise<void> {
    await this.#database.db.deleteFrom('llmTaskModels').where('task', '=', task).execute();
  }

  async addUsage(row: Omit<LlmUsageRow, 'day'>): Promise<void> {
    await this.#database.db
      .insertInto('llmUsageDaily')
      .values({ ...row, day: dayOf(this.#clock.now()) })
      .onConflict((conflict) =>
        conflict
          .columns(['day', 'task', 'provider', 'model', 'principalKind'])
          .doUpdateSet((eb) =>
            Object.fromEntries(
              COUNTED.map((name) => [name, eb(`llmUsageDaily.${name}`, '+', row[name])]),
            ),
          ),
      )
      .execute();
  }

  usage(from: string, to: string): Promise<LlmUsageRow[]> {
    return this.#database.db
      .selectFrom('llmUsageDaily')
      .selectAll()
      .where('day', '>=', from)
      .where('day', '<=', to)
      .orderBy('day', 'desc')
      .orderBy('costMicros', 'desc')
      .execute();
  }

  async monthCost(): Promise<number> {
    const { cost } = await this.#database.db
      .selectFrom('llmUsageDaily')
      .select((eb) => eb.cast<number>(eb.fn.sum('costMicros'), 'bigint').as('cost'))
      .where('day', '>=', `${dayOf(this.#clock.now()).slice(0, 7)}-01`)
      .executeTakeFirstOrThrow();
    return cost ?? 0;
  }
}
