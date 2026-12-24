import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { FileStorage } from '../../domain/ports/files.ts';

const KEY = /^[a-z]+\/[a-f0-9-]{36}(\.[a-z]{2,5})?$/;

/** Files in a folder of the server. */
export class LocalFileStorage implements FileStorage {
  readonly #directory: string;

  constructor(directory: string) {
    this.#directory = directory;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const path = this.#path(key);
    await mkdir(dirname(path), { recursive: true });
    // A crash in the middle of the write must not leave half a file under its final name
    await writeFile(`${path}.part`, data, { mode: 0o600 });
    await rename(`${path}.part`, path);
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.#path(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.#path(key), { force: true });
  }

  #path(key: string): string {
    if (!KEY.test(key)) throw new Error('The storage key is not valid');
    return join(this.#directory, key);
  }
}
