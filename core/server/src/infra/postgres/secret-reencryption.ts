import type { Logger } from '../../domain/ports/platform.ts';
import type { AesGcmSecretBox } from '../crypto/secret-box.ts';
import type { Database } from './database.ts';

/** Context a stored secret is sealed with: its column and its row. */
export function columnContext(table: string, column: string, id: string | boolean): string {
  return `${table}.${column}:${String(id)}`;
}

/**
 * Seals again, with the current master key, every secret still sealed with the previous one.
 * The columns are found by their name, `*_encrypted`.
 * @returns the number of values sealed again.
 */
export async function reencryptSecrets(
  database: Database,
  box: AesGcmSecretBox,
  logger: Logger,
): Promise<number> {
  const { rows: columns } = await database.pool.query<{ table: string; column: string }>(
    `SELECT table_name AS "table", column_name AS "column" FROM information_schema.columns
     WHERE table_schema = current_schema() AND column_name LIKE '%\\_encrypted'`,
  );
  let count = 0;
  for (const { table, column } of columns) {
    // Names come from the catalog of Escale's own schema, never from a request
    const { rows } = await database.pool.query<{ id: string | boolean; value: Buffer }>(
      `SELECT id, "${column}" AS value FROM "${table}" WHERE "${column}" IS NOT NULL`,
    );
    for (const { id, value } of rows) {
      if (!box.isOutdated(value)) continue;
      const context = columnContext(table, column, id);
      const sealed = box.seal(box.open(value, context), context);
      await database.pool.query(
        `UPDATE "${table}" SET "${column}" = $1 WHERE id = $2 AND "${column}" = $3`,
        [sealed, id, value],
      );
      count += 1;
    }
  }
  if (count > 0) logger.info('secrets sealed with the new master key', { count });
  return count;
}
