import { minimumAuditRetentionDays, type createAuditRetention } from "../audit/audit_retention.js";
import type { FastifyInstance, FastifyReply } from "fastify";
import { asRecord } from "@soulstream/wire-schema/json-record";

import {
  SessionReviewPolicyError,
  sessionReviewPolicyApiPayload,
  type SessionReviewPolicy,
} from "../system/session_review_policy.js";
import {
  requireSettingsPage,
  type AdminAccessProvider,
} from "./admin_access.js";

export type AdminSettingsProvider = AdminAccessProvider & {
  auditRetention?: ReturnType<typeof createAuditRetention>;
  getSessionReviewPolicy: () => Promise<SessionReviewPolicy>;
  updateSessionReviewPolicy: (input: {
    sourceAllowlist: readonly unknown[];
    expectedVersion: number;
    updatedBy: string;
  }) => Promise<SessionReviewPolicy>;
};

export const adminSettingsRouteAuthRequirements = {
  "PUT /api/admin/settings/audit-retention": true,
  "GET /api/admin/settings/session-review-policy": true,
  "PUT /api/admin/settings/session-review-policy": true,
} as const;

export function registerAdminSettingsRoutes(
  app: FastifyInstance,
  provider: AdminSettingsProvider,
): void {
  const retention = provider.auditRetention;
  if (retention) {
    const expire = () => {
      void retention.expire().catch(error => app.log.error({ err: error }, "Audit expiry failed"));
    };
    const prepare = () => {
      void retention.prepare().catch(error => app.log.error({ err: error }, "Audit partition preparation failed"));
    };
    const maintain = () => {
      expire();
      prepare();
    };
    const timer = setInterval(maintain, 24 * 60 * 60 * 1000);
    app.addHook("onReady", async () => {
      maintain();
    });
    timer.unref();
    app.addHook("onClose", async () => clearInterval(timer));
  }
  app.put("/api/admin/settings/audit-retention", async (request, reply) => {
    const email = await requireSettingsPage(request, reply, provider, "audit_log");
    if (email === undefined) return reply;
    if (!retention) return reply.code(503).send({ detail: "Audit retention is unavailable" });
    const days = asRecord(request.body)?.audit_retention_days;
    if (typeof days !== "number" || !Number.isInteger(days) || days < minimumAuditRetentionDays || days > 2147483647) {
      return reply.code(422).send({ detail: "audit_retention_days must be an integer of at least 30" });
    }
    await retention.set(days, email);
    return { audit_retention_days: days };
  });
  app.get("/api/admin/settings/session-review-policy", async (request, reply) => {
    const adminEmail = await requireSettingsPage(request, reply, provider, "session_review");
    if (adminEmail === undefined) return reply;
    try {
      return reply.send(sessionReviewPolicyApiPayload(
        await provider.getSessionReviewPolicy(),
      ));
    } catch (error) {
      return sendPolicyError(reply, error);
    }
  });

  app.put("/api/admin/settings/session-review-policy", async (request, reply) => {
    const adminEmail = await requireSettingsPage(request, reply, provider, "session_review");
    if (adminEmail === undefined) return reply;
    const body = asRecord(request.body);
    if (!body) return policyError(reply, 422, "SESSION_REVIEW_POLICY_INVALID", "Request body must be a JSON object");
    if (!Array.isArray(body.sourceAllowlist)) {
      return policyError(reply, 422, "SESSION_REVIEW_POLICY_INVALID", "sourceAllowlist must be an array");
    }
    if (!Number.isSafeInteger(body.expectedVersion) || Number(body.expectedVersion) < 1) {
      return policyError(reply, 422, "SESSION_REVIEW_POLICY_INVALID", "expectedVersion must be a positive integer");
    }
    try {
      const policy = await provider.updateSessionReviewPolicy({
        sourceAllowlist: body.sourceAllowlist,
        expectedVersion: Number(body.expectedVersion),
        updatedBy: adminEmail,
      });
      return reply.send(sessionReviewPolicyApiPayload(policy));
    } catch (error) {
      return sendPolicyError(reply, error);
    }
  });
}

function sendPolicyError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof SessionReviewPolicyError) {
    return policyError(reply, error.statusCode, error.code, error.message);
  }
  throw error;
}

function policyError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
): FastifyReply {
  return reply.code(statusCode).send({ detail: { error: { code, message } } });
}
