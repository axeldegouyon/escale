import type { SettingsService } from '../../app/admin/settings-service.ts';
import type { NotificationService } from '../../app/events/notification-service.ts';
import type { WebhookService } from '../../app/events/webhook-service.ts';
import type { ModelRouter } from '../../app/llm/model-router.ts';
import { auditActor } from '../../app/tools/audit-service.ts';
import { requester, staffOf } from '../access.ts';
import type { HandlersOf } from '../types.ts';
import {
  deliveryView,
  emailSettingsView,
  emailView,
  generalView,
  hostView,
  providerView,
  themeView,
  webhookView,
} from '../views.ts';

interface Dependencies {
  settings: SettingsService;
  notifications: NotificationService;
  models: ModelRouter;
  webhooks: WebhookService;
}

/** Settings of the installation, emails, models and webhooks. */
export function settingsHandlers(
  services: Dependencies,
): HandlersOf<
  | 'getGeneralSettings'
  | 'updateGeneralSettings'
  | 'getEmailSettings'
  | 'updateEmailSettings'
  | 'getHostSettings'
  | 'updateHostSettings'
  | 'updateTheme'
  | 'setLogo'
  | 'deleteLogo'
  | 'sendTestEmail'
  | 'checkEmailDomain'
  | 'listEmails'
  | 'listLlmProviders'
  | 'createLlmProvider'
  | 'updateLlmProvider'
  | 'deleteLlmProvider'
  | 'testLlmModel'
  | 'listTaskModels'
  | 'setTaskModel'
  | 'removeTaskModel'
  | 'listWebhooks'
  | 'createWebhook'
  | 'updateWebhook'
  | 'deleteWebhook'
  | 'testWebhook'
  | 'listWebhookDeliveries'
> {
  const { settings, notifications, models, webhooks } = services;
  return {
    async getGeneralSettings() {
      return generalView(await settings.general());
    },
    async updateGeneralSettings(request) {
      const actor = auditActor(requester(request));
      return generalView(await settings.updateGeneral(actor, request.body));
    },
    async getEmailSettings() {
      return emailSettingsView(await settings.email());
    },
    async updateEmailSettings(request) {
      const actor = auditActor(requester(request));
      return emailSettingsView(await settings.updateEmail(actor, request.body));
    },
    async getHostSettings() {
      return hostView(await settings.host());
    },
    async updateHostSettings(request) {
      const { customerAttributes, ...input } = request.body;
      const changes = {
        ...input,
        ...(customerAttributes ? { customerAttributeSchema: customerAttributes } : {}),
      };
      return hostView(await settings.updateHost(auditActor(requester(request)), changes));
    },
    async updateTheme(request) {
      return themeView(await settings.updateTheme(auditActor(requester(request)), request.body));
    },
    async setLogo(request) {
      return themeView(await settings.setLogo(auditActor(requester(request)), request.file!));
    },
    async deleteLogo(request) {
      return themeView(await settings.setLogo(auditActor(requester(request)), null));
    },
    sendTestEmail: (request) => notifications.sendTest(staffOf(request)),
    checkEmailDomain: (request) =>
      settings.checkEmailDomain(auditActor(requester(request)), request.body.dkimSelector),
    async listEmails({ query: { limit = 50, cursor, ...filter } }) {
      const page = await notifications.list(filter, { limit, cursor });
      return { items: page.items.map(emailView), nextCursor: page.nextCursor };
    },
    async listLlmProviders() {
      return { items: (await models.listProviders()).map(providerView) };
    },
    async createLlmProvider(request) {
      const actor = auditActor(requester(request));
      return providerView(await models.createProvider(actor, request.body));
    },
    async updateLlmProvider(request) {
      const actor = auditActor(requester(request));
      return providerView(await models.updateProvider(actor, request.path.id, request.body));
    },
    deleteLlmProvider: (request) =>
      models.deleteProvider(auditActor(requester(request)), request.path.id),
    testLlmModel: ({ path, body }) => models.testModel(path.id, body.model, body.embeddings),
    async listTaskModels() {
      return { items: await models.taskModels() };
    },
    setTaskModel(request) {
      const { path, body } = request;
      return models.setTaskModel(auditActor(requester(request)), {
        fallbackProviderId: null,
        fallbackModel: null,
        fallbackInputPriceMicros: null,
        fallbackOutputPriceMicros: null,
        ...body,
        task: path.task,
      });
    },
    removeTaskModel: (request) =>
      models.removeTaskModel(auditActor(requester(request)), request.path.task),
    async listWebhooks() {
      return { items: (await webhooks.list()).map(webhookView) };
    },
    async createWebhook(request) {
      const { endpoint, secret } = await webhooks.create(
        auditActor(requester(request)),
        request.body,
      );
      return { webhook: webhookView(endpoint), secret };
    },
    async updateWebhook(request) {
      const { path, body } = request;
      return webhookView(await webhooks.update(auditActor(requester(request)), path.id, body));
    },
    deleteWebhook: (request) => webhooks.delete(auditActor(requester(request)), request.path.id),
    async testWebhook({ path }) {
      return deliveryView(await webhooks.sendTest(path.id));
    },
    async listWebhookDeliveries({ path, query: { limit = 50, cursor } }) {
      const page = await webhooks.deliveries(path.id, { limit, cursor });
      return { items: page.items.map(deliveryView), nextCursor: page.nextCursor };
    },
  };
}
