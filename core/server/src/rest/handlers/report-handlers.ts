import type { InsightService } from '../../app/admin/insight-service.ts';
import type { ReportService } from '../../app/admin/report-service.ts';
import type { ModelRouter } from '../../app/llm/model-router.ts';
import type { PrivacyService } from '../../app/privacy/privacy-service.ts';
import { auditActor, type AuditService } from '../../app/tools/audit-service.ts';
import { requester } from '../access.ts';
import type { HandlersOf } from '../types.ts';
import { auditView, privacyView, toolCallView } from '../views.ts';

interface Dependencies {
  reports: ReportService;
  insights: InsightService;
  models: ModelRouter;
  audit: AuditService;
  privacy: PrivacyService;
}

/** Reports, topics, the audit log and the requests about personal data. */
export function reportHandlers(
  services: Dependencies,
): HandlersOf<
  | 'getReport'
  | 'getUsage'
  | 'listTopics'
  | 'createTopic'
  | 'getTopicFigures'
  | 'updateTopic'
  | 'mergeTopic'
  | 'listAuditLog'
  | 'listToolCalls'
  | 'createPrivacyRequest'
  | 'getPrivacyRequest'
  | 'getPrivacyArchive'
> {
  const { reports, insights, models, audit, privacy } = services;
  return {
    getReport: ({ query }) => reports.report(query.from, query.to),
    async getUsage({ query }) {
      return { items: await models.usage(query.from, query.to) };
    },
    async listTopics() {
      return { items: await insights.list() };
    },
    createTopic: (request) => insights.create(auditActor(requester(request)), request.body),
    async getTopicFigures({ query }) {
      return { items: await insights.figures(query.from, query.to) };
    },
    updateTopic: (request) =>
      insights.update(auditActor(requester(request)), request.path.id, request.body),
    mergeTopic: (request) =>
      insights.merge(auditActor(requester(request)), request.path.id, request.body.intoId),
    async listAuditLog({ query: { limit = 50, cursor, ...filter } }) {
      const page = await audit.list(filter, { limit, cursor });
      return { items: page.items.map(auditView), nextCursor: page.nextCursor };
    },
    async listToolCalls({ query: { limit = 50, cursor, tool, ...filter } }) {
      const page = await audit.listToolCalls(
        { ...filter, ...(tool ? { toolName: tool } : {}) },
        { limit, cursor },
      );
      return { items: page.items.map(toolCallView), nextCursor: page.nextCursor };
    },
    async createPrivacyRequest(request) {
      const { kind, customerExternalId } = request.body;
      return privacyView(await privacy.request(requester(request), kind, customerExternalId));
    },
    async getPrivacyRequest({ path }) {
      return privacyView(await privacy.get(path.id));
    },
    async getPrivacyArchive(request) {
      const data = await privacy.archive(requester(request), request.path.id);
      return { data, mediaType: 'application/octet-stream', fileName: `${request.path.id}.json` };
    },
  };
}
