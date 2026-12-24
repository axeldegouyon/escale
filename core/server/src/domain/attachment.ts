import type { ID } from './ids.ts';

export interface Attachment {
  id: ID;
  ticketId: ID | null;
  messageId: ID | null;
  customerId: ID | null;
  staffId: ID | null;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  sha256: Buffer;
  storageKey: string;
  keyEncrypted: Buffer;
  scanStatus: 'clean' | 'not_scanned';
  createdAt: Date;
}

const startsWith =
  (...bytes: number[]) =>
  (data: Buffer): boolean =>
    bytes.every((byte, index) => data[index] === byte);

/** Accepts UTF-8 text without control characters, hence no program under a text name. */
function isText(data: Buffer): boolean {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    // eslint-disable-next-line no-control-regex -- control characters are what is looked for
    return !/[\0-\x08\x0e-\x1a\x1c-\x1f]/.test(text);
  } catch {
    return false;
  }
}

const isZip = startsWith(0x50, 0x4b, 0x03, 0x04);
/** An Office file is an archive that names its main part near its start or its end. */
const isOffice =
  (part: string) =>
  (data: Buffer): boolean =>
    isZip(data) && data.includes(part) && data.includes('[Content_Types].xml');
const isWebp = (data: Buffer): boolean =>
  data.subarray(0, 4).toString('latin1') === 'RIFF' &&
  data.subarray(8, 12).toString('latin1') === 'WEBP';

/** Accepted files: extension, media type, and what the content must look like. */
const TYPES: Record<string, { mediaType: string; matches: (data: Buffer) => boolean }> = {
  png: { mediaType: 'image/png', matches: startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a) },
  jpg: { mediaType: 'image/jpeg', matches: startsWith(0xff, 0xd8, 0xff) },
  jpeg: { mediaType: 'image/jpeg', matches: startsWith(0xff, 0xd8, 0xff) },
  gif: { mediaType: 'image/gif', matches: startsWith(0x47, 0x49, 0x46, 0x38) },
  webp: { mediaType: 'image/webp', matches: isWebp },
  pdf: { mediaType: 'application/pdf', matches: startsWith(0x25, 0x50, 0x44, 0x46, 0x2d) },
  txt: { mediaType: 'text/plain', matches: isText },
  log: { mediaType: 'text/plain', matches: isText },
  csv: { mediaType: 'text/csv', matches: isText },
  docx: {
    mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    matches: isOffice('word/'),
  },
  xlsx: {
    mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    matches: isOffice('xl/'),
  },
};
export const ACCEPTED_EXTENSIONS = Object.keys(TYPES);

/** Media types a model can read. */
export const READABLE_MEDIA_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/pdf',
]);

/** Gives the media type of a file whose content matches its extension, or `null`. */
export function mediaTypeOf(fileName: string, data: Buffer): string | null {
  const extension = fileName.split('.').pop()?.toLowerCase() ?? '';
  const type = Object.hasOwn(TYPES, extension) ? TYPES[extension] : undefined;
  return type?.matches(data) ? type.mediaType : null;
}

/** Makes a file name safe to show and to send in a header. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base
    // eslint-disable-next-line no-control-regex -- control characters are what is removed
    .replaceAll(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069"<>|:*?;]/g, '_')
    .trim();
  if (cleaned.length <= 200) return cleaned === '' ? 'file' : cleaned;
  const extension = cleaned.slice(cleaned.lastIndexOf('.')).slice(0, 10);
  return `${cleaned.slice(0, 200 - extension.length)}${extension}`;
}
