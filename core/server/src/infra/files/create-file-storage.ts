import type { FilesConfig } from '../../config/config.ts';
import type { FileStorage } from '../../domain/ports/files.ts';
import { LocalFileStorage } from './local-file-storage.ts';
import { S3FileStorage } from './s3-file-storage.ts';

/** Builds what keeps the files. A new storage is a new adapter and a case here. */
export function createFileStorage(config: FilesConfig): FileStorage {
  switch (config.driver) {
    case 'local':
      return new LocalFileStorage(config.directory);
    case 's3':
      return new S3FileStorage(config);
  }
}
