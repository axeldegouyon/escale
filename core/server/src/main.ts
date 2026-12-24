import { serve } from '@hono/node-server';
import { createApplication } from './composition.ts';
import { ConfigError, loadConfig, type Config } from './config/config.ts';
import { errorFields, JsonLogger } from './logging/logger.ts';

const STOP_TIMEOUT_MS = 25_000;

/** Reads the configuration, or stops the process with a message for the operator. */
function readConfig(): Config {
  try {
    return loadConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}

const config = readConfig();
const logger = new JsonLogger(config.logLevel);
const application = createApplication(config, logger);
try {
  await application.prepare();
} catch (error) {
  logger.error('start failed', errorFields(error));
  process.exit(1);
}
application.jobs.start(config.jobConcurrency);
const server = serve(
  { fetch: application.router.fetch, hostname: config.host, port: config.port },
  ({ port }) => logger.info('server started', { port }),
);
if ((await application.staff.list()).length === 0) {
  logger.warn('no administrator yet: create the setup link with "node src/cli.ts setup-link"');
}

/** Stops taking work, lets the current one end, then closes the connections. */
async function stop(signal: string): Promise<void> {
  logger.info('server stopping', { signal });
  setTimeout(() => process.exit(1), STOP_TIMEOUT_MS).unref();
  application.endStreams();
  await Promise.all([
    new Promise<void>((resolve) => server.close(() => resolve())),
    application.jobs.stop(),
  ]);
  await application.close();
  process.exit(0);
}
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => void stop(signal));
}
