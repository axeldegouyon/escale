import { createTransport } from 'nodemailer';
import type { EmailSender, OutgoingEmail } from '../../domain/ports/communication.ts';
import type { SecretBox } from '../../domain/ports/platform.ts';
import type { EmailSettings } from '../../domain/settings.ts';

const TIMEOUT_MS = 15_000;

/** Sends emails through the SMTP server of the settings. */
export class SmtpEmailSender implements EmailSender {
  readonly #box: SecretBox;

  constructor(box: SecretBox) {
    this.#box = box;
  }

  async send(settings: EmailSettings, email: OutgoingEmail): Promise<string> {
    const { smtpHost, smtpPort, smtpTls, smtpUsername, smtpPasswordEncrypted } = settings;
    if (!smtpHost || !settings.fromAddress) throw new Error('No email server is set');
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
        from: { name: settings.fromName ?? '', address: settings.fromAddress },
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
