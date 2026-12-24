import type { SettingsReader } from '../../app/admin/settings-reader.ts';
import type { SettingsService } from '../../app/admin/settings-service.ts';
import type { NotificationService } from '../../app/events/notification-service.ts';
import type { AttachmentService } from '../../app/files/attachment-service.ts';
import type { CustomerIdentityService } from '../../app/identity/customer-identity-service.ts';
import type { TicketService } from '../../app/tickets/ticket-service.ts';
import { ACCEPTED_EXTENSIONS } from '../../domain/attachment.ts';
import { notFound } from '../../domain/errors.ts';
import { requester } from '../access.ts';
import type { HandlersOf } from '../types.ts';
import { themeView } from '../views.ts';

const LOGO_MAX_AGE = 300;

interface Dependencies {
  apiVersion: string;
  passwordMinLength: number;
  reader: SettingsReader;
  settings: SettingsService;
  tickets: TicketService;
  attachments: AttachmentService;
  identity: CustomerIdentityService;
  notifications: NotificationService;
}

/** What anyone may read, and the contact form of the visitors. */
export function publicHandlers(
  services: Dependencies,
): HandlersOf<'getPublicConfig' | 'getLogo' | 'openFile' | 'contactSupport'> {
  return {
    async getPublicConfig() {
      const [general, theme, categories] = await Promise.all([
        services.reader.current(),
        services.settings.theme(),
        services.tickets.categories(),
      ]);
      const { captchaProvider, captchaSiteKey } = general;
      return {
        apiVersion: services.apiVersion,
        instanceName: general.instanceName,
        defaultLanguage: general.defaultLanguage,
        languages: general.languages,
        captcha:
          captchaProvider !== 'none' && captchaSiteKey
            ? { provider: captchaProvider, siteKey: captchaSiteKey }
            : null,
        allowedOrigins: general.corsAllowedOrigins,
        attachments: {
          maxBytes: await services.attachments.maxBytes(),
          extensions: ACCEPTED_EXTENSIONS,
        },
        categories: categories
          .filter((category) => category.active)
          .map(({ id, key, labels }) => ({ id, key, label: labels })),
        theme: themeView(theme),
        passwordMinLength: services.passwordMinLength,
      };
    },
    async getLogo() {
      const logo = await services.settings.logo();
      if (!logo) throw notFound('Logo');
      return { ...logo, maxAge: LOGO_MAX_AGE };
    },
    async openFile({ path }) {
      const { attachment, data } = await services.attachments.openLink(path.token);
      const { mediaType, fileName } = attachment;
      const isImage = mediaType.startsWith('image/');
      return { data, mediaType, ...(isImage ? {} : { fileName }) };
    },
    async contactSupport(request) {
      const { email, message, captchaToken } = request.body;
      await services.identity.assertHuman(captchaToken);
      const { language } = requester(request);
      await services.notifications.contactSupport(email, message, language);
    },
  };
}
