import { createApplication } from './composition.ts';
import { loadConfig } from './config/config.ts';
import { JsonLogger } from './logging/logger.ts';

const HELP = `Usage: node src/cli.ts <command>

  setup-link   Create the link that makes the first administrator. It works once.
`;

/** Prints a new setup link. @returns the exit code. */
async function createSetupLink(): Promise<number> {
  const application = createApplication(loadConfig(), new JsonLogger('error'));
  try {
    await application.prepare();
    const link = await application.staff.createSetupLink();
    if (!link) {
      process.stderr.write('An administrator exists already: ask for an invitation instead.\n');
      return 1;
    }
    process.stdout.write(`${link.url ?? `Setup token: ${link.token}`}\n`);
    process.stdout.write(`Valid until ${link.expiresAt.toISOString()}\n`);
    return 0;
  } finally {
    await application.close();
  }
}

if (process.argv[2] === 'setup-link') {
  try {
    process.exitCode = await createSetupLink();
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = 1;
  }
} else {
  process.stdout.write(HELP);
  process.exitCode = process.argv[2] === undefined || process.argv[2] === 'help' ? 0 : 1;
}
