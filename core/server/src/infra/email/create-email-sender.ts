import type { EmailConfig } from '../../config/config.ts';
import type { SettingsRepository } from '../../domain/ports/admin.ts';
import type { EmailSender } from '../../domain/ports/communication.ts';
import type { Clock, SecretBox } from '../../domain/ports/platform.ts';
import { HttpEmailSender } from './http-email-sender.ts';
import { SmtpEmailSender } from './smtp-email-sender.ts';

/** Builds what sends the emails. A new way to send them is a new adapter and a case here. */
export function createEmailSender(
  config: EmailConfig,
  settings: Pick<SettingsRepository, 'email'>,
  box: SecretBox,
  clock: Clock,
): EmailSender {
  switch (config.driver) {
    case 'smtp':
      return new SmtpEmailSender(settings, box);
    case 'http':
      return new HttpEmailSender(config, clock);
  }
}
