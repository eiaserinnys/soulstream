import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  authorizeAutomation,
  catalogResponse,
  getCardAutomationState,
  getFolderAutomationBindings,
  listCardReviewVerdicts,
  putCardAutomationHead,
  putFolderAutomationBindings,
  resetCardAutomationState,
  sendError,
  serviceContext,
  type AutomationServiceContext,
  type AutomationSettingsRouteOptions,
} from "./service.js";
export type { AutomationSettingsRouteOptions };
import {
  activateAutomationRevision,
  archiveAutomationRule,
  createAutomationRule,
  getAutomationRule,
  listAutomationRevisions,
  listAutomationRules,
  updateAutomationRule,
  updateAutomationRuleState,
  validateAutomationRuleDefinition,
} from "./rule_service.js";
import {
  getAutomationKillSwitch,
  getAutomationRun,
  listAutomationRuns,
  listShadowComparisons,
  replayAutomationRun,
  updateAutomationKillSwitch,
} from "./run_service.js";

const base = "/api/settings/automation";

export const automationSettingsRouteAuthRequirements = {
  [`GET ${base}/catalog`]: true,
  [`GET ${base}/rules`]: true,
  [`POST ${base}/rules`]: true,
  [`POST ${base}/rules/validate`]: true,
  [`GET ${base}/rules/:ruleId`]: true,
  [`PUT ${base}/rules/:ruleId`]: true,
  [`DELETE ${base}/rules/:ruleId`]: true,
  [`POST ${base}/rules/:ruleId/state`]: true,
  [`GET ${base}/rules/:ruleId/revisions`]: true,
  [`POST ${base}/rules/:ruleId/revisions/:revisionId/activate`]: true,
  [`GET ${base}/runs`]: true,
  [`GET ${base}/runs/:runId`]: true,
  [`POST ${base}/runs/:runId/replay`]: true,
  [`GET ${base}/kill-switch`]: true,
  [`PUT ${base}/kill-switch`]: true,
  [`GET ${base}/folders/:folderId/bindings`]: true,
  [`PUT ${base}/folders/:folderId/bindings`]: true,
  [`GET ${base}/cards/:cardId/state`]: true,
  [`POST ${base}/cards/:cardId/reset`]: true,
  [`GET ${base}/shadow/comparisons`]: true,
  [`PUT ${base}/cards/:cardId/head`]: true,
  [`GET ${base}/cards/:cardId/verdicts`]: true,
} as const;

type RouteHandler = (
  request: FastifyRequest,
  reply: FastifyReply,
  context: AutomationServiceContext,
) => Promise<unknown> | unknown;

export function registerAutomationSettingsRoutes(
  app: FastifyInstance,
  options: AutomationSettingsRouteOptions,
): void {
  const wrap = (handler: RouteHandler) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      const identity = await authorizeAutomation(request, reply, options);
      if (!identity) return reply;
      try {
        const context = await serviceContext(options, identity, request);
        return await handler(request, reply, context);
      } catch (error) {
        return sendError(reply, error);
      }
    };

  app.get(`${base}/catalog`, wrap(async () => catalogResponse()));

  app.get(`${base}/rules`, wrap(async (request, _reply, context) =>
    listAutomationRules(context, request.query)));

  app.post(`${base}/rules`, wrap(async (request, reply, context) => {
    const result = await createAutomationRule(context, request.body);
    reply.code(201);
    return result;
  }));

  app.post(`${base}/rules/validate`, wrap(async (request, _reply, _context) =>
    validateAutomationRuleDefinition(request.body)));

  app.get(`${base}/rules/:ruleId`, wrap(async (request, _reply, context) => {
    const { ruleId } = request.params as { ruleId: string };
    return getAutomationRule(context, ruleId);
  }));

  app.put(`${base}/rules/:ruleId`, wrap(async (request, _reply, context) => {
    const { ruleId } = request.params as { ruleId: string };
    return updateAutomationRule(context, ruleId, request.body);
  }));

  app.delete(`${base}/rules/:ruleId`, wrap(async (request, _reply, context) => {
    const { ruleId } = request.params as { ruleId: string };
    return archiveAutomationRule(context, ruleId, request.body);
  }));

  app.post(`${base}/rules/:ruleId/state`, wrap(async (request, _reply, context) => {
    const { ruleId } = request.params as { ruleId: string };
    return updateAutomationRuleState(context, ruleId, request.body);
  }));

  app.get(`${base}/rules/:ruleId/revisions`, wrap(async (request, _reply, context) => {
    const { ruleId } = request.params as { ruleId: string };
    return listAutomationRevisions(context, ruleId);
  }));

  app.post(`${base}/rules/:ruleId/revisions/:revisionId/activate`, wrap(async (request, _reply, context) => {
    const { ruleId, revisionId } = request.params as { ruleId: string; revisionId: string };
    return activateAutomationRevision(context, ruleId, revisionId, request.body);
  }));

  app.get(`${base}/runs`, wrap(async (request, _reply, context) =>
    listAutomationRuns(context, request.query)));

  app.get(`${base}/runs/:runId`, wrap(async (request, _reply, context) => {
    const { runId } = request.params as { runId: string };
    return getAutomationRun(context, runId);
  }));

  app.post(`${base}/runs/:runId/replay`, wrap(async (request, reply, context) => {
    const { runId } = request.params as { runId: string };
    const result = await replayAutomationRun(context, runId);
    options.onWake?.();
    reply.code(202);
    return result;
  }));

  app.get(`${base}/kill-switch`, wrap(async (request, _reply, context) =>
    getAutomationKillSwitch(context, request.query)));

  app.put(`${base}/kill-switch`, wrap(async (request, _reply, context) =>
    updateAutomationKillSwitch(context, request.body)));

  app.get(`${base}/folders/:folderId/bindings`, wrap(async (request, _reply, context) => {
    const { folderId } = request.params as { folderId: string };
    return getFolderAutomationBindings(context, folderId);
  }));

  app.put(`${base}/folders/:folderId/bindings`, wrap(async (request, _reply, context) => {
    const { folderId } = request.params as { folderId: string };
    return putFolderAutomationBindings(context, folderId, request.body);
  }));

  app.get(`${base}/cards/:cardId/state`, wrap(async (request, _reply, context) => {
    const { cardId } = request.params as { cardId: string };
    return getCardAutomationState(context, cardId, request.query);
  }));

  app.post(`${base}/cards/:cardId/reset`, wrap(async (request, _reply, context) => {
    const { cardId } = request.params as { cardId: string };
    return resetCardAutomationState(context, cardId, request.query);
  }));

  app.get(`${base}/shadow/comparisons`, wrap(async (request, _reply, context) =>
    listShadowComparisons(context, request.query)));

  app.put(`${base}/cards/:cardId/head`, wrap(async (request, _reply, context) => {
    const { cardId } = request.params as { cardId: string };
    return putCardAutomationHead(context, cardId, request.body);
  }));

  app.get(`${base}/cards/:cardId/verdicts`, wrap(async (request, _reply, context) => {
    const { cardId } = request.params as { cardId: string };
    return listCardReviewVerdicts(context, cardId, request.query);
  }));
}
