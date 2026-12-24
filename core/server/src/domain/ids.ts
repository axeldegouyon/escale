import { randomUUIDv7 } from 'node:crypto';

/** A UUIDv7 in its canonical text form. */
export type ID = string;

/** Creates a primary key: known before the insert and sorted by time. */
export function newId(): ID {
  return randomUUIDv7();
}
