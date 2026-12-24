import { AwsClient } from 'aws4fetch';
import type { FileStorage } from '../../domain/ports/files.ts';

const TIMEOUT_MS = 60_000;

export interface S3Options {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** Files in an S3-compatible bucket, with path-style addresses. */
export class S3FileStorage implements FileStorage {
  readonly #client: AwsClient;
  readonly #base: string;

  constructor({ endpoint, bucket, region, accessKeyId, secretAccessKey }: S3Options) {
    this.#client = new AwsClient({ accessKeyId, secretAccessKey, region, service: 's3' });
    this.#base = `${endpoint.replace(/\/$/, '')}/${encodeURIComponent(bucket)}`;
  }

  async put(key: string, data: Buffer): Promise<void> {
    await this.#send('PUT', key, new Uint8Array(data));
  }

  async get(key: string): Promise<Buffer | null> {
    const response = await this.#send('GET', key);
    return response.status === 404 ? null : Buffer.from(await response.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    await this.#send('DELETE', key);
  }

  /** @throws Error for any answer but a success or a missing file. */
  async #send(method: string, key: string, body?: Uint8Array<ArrayBuffer>): Promise<Response> {
    const response = await this.#client.fetch(`${this.#base}/${key}`, {
      method,
      ...(body ? { body } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok && response.status !== 404) {
      await response.body?.cancel();
      throw new Error(`The file storage answered ${response.status}`);
    }
    return response;
  }
}
