import { sql } from 'kysely';
import type { ReportRepository } from '../../domain/ports/admin.ts';
import type { TicketTimes } from '../../domain/report.ts';
import type { Database } from './database.ts';

export class PgReportRepository implements ReportRepository {
  readonly #database: Database;

  constructor(database: Database) {
    this.#database = database;
  }

  async ticketTimes(from: string, to: string): Promise<TicketTimes[]> {
    const { rows } = await sql<TicketTimes>`
      WITH times AS (
        SELECT c.key AS category, t.solved_by,
          extract(epoch FROM t.first_response_at - t.created_at) AS response,
          extract(epoch FROM t.solved_at - t.created_at) AS resolution
        FROM tickets t JOIN ticket_categories c ON c.id = t.category_id
        WHERE t.created_at >= ${from}::date AND t.created_at < ${to}::date + 1
          AND t.merged_into_id IS NULL
      )
      SELECT category, solved_by, count(*)::int AS tickets,
        round(percentile_cont(0.5) WITHIN GROUP (ORDER BY response))::int AS first_response_median,
        round(percentile_cont(0.9) WITHIN GROUP (ORDER BY response))::int AS first_response_p90,
        round(percentile_cont(0.5) WITHIN GROUP (ORDER BY resolution))::int AS resolution_median,
        round(percentile_cont(0.9) WITHIN GROUP (ORDER BY resolution))::int AS resolution_p90
      FROM times GROUP BY category, solved_by ORDER BY category, solved_by NULLS LAST`.execute(
      this.#database.db,
    );
    return rows;
  }
}
