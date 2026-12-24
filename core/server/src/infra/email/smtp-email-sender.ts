import { createTransport } from 'nodemailer';
import type { EmailSender, OutgoingEmail } from '../../domain/ports/communication.ts';
import type { SettingsRepository } from '../../domain/ports/admin.ts';
import type { SecretBox } from '../../domain/ports/platform.ts';

const TIMEOUT_MS = 15_000;

/** Sends emails through the SMTP server of the settings. */
export class SmtpEmailSender implements EmailSender {
  readonly #settings: Pick<SettingsRepository, 'email'>;
  readonly #box: SecretBox;

  constructor(settings: Pick<SettingsRepository, 'email'>, box: SecretBox) {
    this.#settings = settings;
    this.#box = box;
  }

  async send(email: OutgoingEmail): Promise<string> {
    const { smtpHost, smtpPort, smtpTls, smtpUsername, smtpPasswordEncrypted } =
      await this.#settings.email();
    if (!smtpHost) throw new Error('No email server is set');
    const transport = createTransport({
      host: smtpHost,
      port: smtpPort ?? (smtpTls === 'tls' ? 465 : 587),
      secure: smtpTls === 'tls',
      requireTLS: smtpTls === 'starttls',
      ignoreTLS: smtpTls === 'none',
      ...(smtpUsername
        ? {
            auth: {
              user: smtpUsername,
              pass: smtpPasswordEncrypted
                ? this.#box
                    .open(smtpPasswordEncrypted, 'email_settings.smtp_password_encrypted:true')
                    .toString()
                : '',
            },
          }
        : {}),
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: TIMEOUT_MS,
      // A message is only text: nothing in it may make the server read a file or a URL
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    try {
      const result = await transport.sendMail({
        // The same ID for every try lets the servers on the way drop a second copy
        messageId: `<${email.id}@${email.from.address.split('@').at(-1)!}>`,
        from: email.from,
        to: { name: '', address: email.to },
        ...(email.replyTo ? { replyTo: { name: '', address: email.replyTo } } : {}),
        subject: email.subject,
        text: email.text,
        html: email.html,
        headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All' },
      });
      return result.messageId;
    } finally {
      transport.close();
    }
  }
}
