import type { Clock } from '../../domain/ports/platform.ts';

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}
