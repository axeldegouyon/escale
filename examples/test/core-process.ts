import { spawn } from 'node:child_process';
import { join } from 'node:path';

/** A Core in a process of its own. */
export interface CoreProcess {
  url: string;
  stop: () => Promise<void>;
}

/** Starts the Core as the image does. */
export async function startCore(variables: Record<string, string>): Promise<CoreProcess> {
  const main = join(import.meta.dirname, '../../core/server/src/main.ts');
  const child = spawn(process.execPath, [main], {
    env: { ...variables, ESCALE_PORT: '0', ESCALE_HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const port = await new Promise<string>((resolve, reject) => {
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      const found = /"port":(\d+)/.exec(output)?.[1];
      if (found) resolve(found);
    });
    child.once('exit', () => reject(new Error(`The Core did not start: ${output}`)));
  });
  const stop = async (): Promise<void> => {
    const ended = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await ended;
  };
  return { url: `http://127.0.0.1:${port}`, stop };
}
