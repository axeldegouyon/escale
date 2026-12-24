import { connect } from 'node:net';
import type { MalwareScanner } from '../../domain/ports/files.ts';

const TIMEOUT_MS = 30_000;
const CHUNK = 64 * 1024;

/** Scans files with a ClamAV daemon, through its INSTREAM command. */
export class ClamAvScanner implements MalwareScanner {
  readonly #host: string;
  readonly #port: number;

  constructor(host: string, port: number) {
    this.#host = host;
    this.#port = port;
  }

  isClean(data: Buffer): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: this.#host, port: this.#port });
      let answer = '';
      socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error('The malware scan timed out')));
      socket.on('error', reject);
      socket.on('data', (part) => (answer += part.toString('latin1')));
      socket.on('close', () => {
        if (/\bOK\0?\s*$/.test(answer)) resolve(true);
        else if (answer.includes('FOUND')) resolve(false);
        else reject(new Error('The malware scanner gave no result'));
      });
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        for (let start = 0; start < data.length; start += CHUNK) {
          const part = data.subarray(start, start + CHUNK);
          const size = Buffer.alloc(4);
          size.writeUInt32BE(part.length);
          socket.write(size);
          socket.write(part);
        }
        // A part of size zero ends the stream
        socket.write(Buffer.alloc(4));
      });
    });
  }
}
