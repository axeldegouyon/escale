import type { Job } from '../../domain/job.ts';
import type { AttachmentRepository } from '../../domain/ports/files.ts';
import type { Clock, JobQueue, Logger } from '../../domain/ports/platform.ts';
import type { RetentionRepository } from '../../domain/ports/privacy.ts';
import type { TicketRepository } from '../../domain/ports/tickets.ts';
import type { SettingsReader } from '../admin/settings-reader.ts';
import type { AttachmentService } from '../files/attachment-service.ts';
import type { JobHandler } from '../jobs/job-runner.ts';

const BATCH = 200;

/** Work done once a night, with its name for the logs. */
export interface NightlyTask {
  name: string;
  run(): Promise<unknown>;
}

export interface RetentionOptions {
  /** Hour of the nightly work, in UTC. */
  nightHour: number;
  /** Days the details of the runs, the finished actions, the jobs and the emails are kept. */
  detailsDays: number;
}

interface Dependencies {
  retention: RetentionRepository;
  tickets: TicketRepository;
  attachmentRows: AttachmentRepository;
  attachments: AttachmentService;
  settings: SettingsReader;
  /** Other tasks of the night, such as the suggestions. */
  tasks: readonly NightlyTask[];
  jobs: JobQueue;
  clock: Clock;
  logger: Logger;
}

/** Deletes data on schedule and runs the other tasks of the night. */
export class RetentionService implements JobHandler {
  readonly #deps: Dependencies;
  readonly #options: RetentionOptions;

  constructor(dependencies: Dependencies, options: RetentionOptions) {
    this.#deps = dependencies;
    this.#options = options;
  }

  /** Plans the next night. Calling it twice, or on two instances, plans it once. */
  async schedule(): Promise<void> {
    const { jobs, clock } = this.#deps;
    const { nightHour } = this.#options;
    const next = clock.now();
    if (next.getUTCHours() >= nightHour) next.setUTCDate(next.getUTCDate() + 1);
    next.setUTCHours(nightHour, 0, 0, 0);
    await jobs.enqueue({
      kind: 'nightly',
      payload: {},
      runAt: next,
      dedupeKey: `nightly:${next.toISOString().slice(0, 10)}`,
    });
  }

  async handle(_job: Job): Promise<void> {
    const { logger, tasks } = this.#deps;
    // The next night is planned first, so a failure of this one cannot stop the schedule
    await this.schedule();
    const failures: string[] = [];
    for (const task of [{ name: 'retention', run: () => this.deleteOldData() }, ...tasks]) {
      try {
        await task.run();
      } catch (error) {
        failures.push(task.name);
        logger.error('nightly task failed', {
          task: task.name,
          reason: (error as Error).message.slice(0, 300),
        });
      }
    }
    if (failures.length > 0) throw new Error(`Nightly tasks failed: ${failures.join(', ')}`);
  }

  /** Deletes the tickets past their retention, then the details that are only useful for a while. */
  async deleteOldData(): Promise<void> {
    const { retention, tickets, attachmentRows, attachments, settings, clock, logger } = this.#deps;
    const now = clock.now();
    const { ticketRetentionMonths } = await settings.current();
    const limit = new Date(now);
    limit.setUTCMonth(limit.getUTCMonth() - ticketRetentionMonths);
    let deleted = 0;
    for (;;) {
      const ids = await retention.ticketsOverBefore(limit, BATCH);
      for (const id of ids) {
        for (const file of await attachmentRows.ofTicket(id)) await attachments.delete(file);
        await tickets.delete(id);
      }
      deleted += ids.length;
      if (ids.length < BATCH) break;
    }
    const before = new Date(now.getTime() - this.#options.detailsDays * 86_400_000);
    logger.info('old data deleted', {
      tickets: deleted,
      ...(await retention.deleteOld({ before, now })),
    });
  }
}
