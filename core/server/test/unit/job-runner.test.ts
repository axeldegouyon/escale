import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { test } from 'node:test';
import { JobRunner } from '../../src/app/jobs/job-runner.ts';
import type { Job } from '../../src/domain/job.ts';
import type { JobStore, Logger } from '../../src/domain/ports/platform.ts';

const LOGGER: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

test('a long job keeps its lease until it ends', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval'] });
  const calls: string[] = [];
  const job: Job = { id: 'job', kind: 'nightly', payload: {}, attempts: 1, maxAttempts: 6 };
  const record = (name: string) => async (): Promise<void> => {
    calls.push(name);
    await Promise.resolve();
  };
  const store: JobStore = {
    claim: () => Promise.resolve(job),
    extend: record('extend'),
    complete: record('complete'),
    retry: record('retry'),
    fail: record('fail'),
  };
  let end = (): void => undefined;
  const handle = (): Promise<void> => new Promise((resolve) => (end = resolve));
  const runner = new JobRunner(store, new Map([['nightly', { handle }]]), LOGGER);
  const running = runner.runOnce();
  await turn();
  context.mock.timers.tick(210_000);
  assert.deepEqual(calls, ['extend', 'extend']);
  end();
  await running;
  context.mock.timers.tick(210_000);
  assert.deepEqual(calls, ['extend', 'extend', 'complete']);
});
