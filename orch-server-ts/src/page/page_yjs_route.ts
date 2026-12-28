import type { FastifyBaseLogger, FastifyInstance } from "fastify";

import type { NodeCredentialResolver } from "../node_credentials/types.js";
import {
  registerPageBrowserRoutes,
  type PageBrowserRouteOptions,
} from "./page_browser_routes.js";
import { registerPageYjsHostOperationRoutes, type PageYjsHostOperationOptions } from "./page_host_operations.js";
import type { PageYjsService } from "./page_service.js";
import type { PageUpdatedObserver } from "./page_update_notifications.js";
import {
  registerPlannerRoutes,
  type PlannerRouteOptions,
} from "../planner/planner_routes.js";

export const pageYjsRouteAuthRequirements = {
  "POST /api/page-yjs/host/{operation}": true,
} as const;

export interface PageYjsRouteOptions {
  createService: (logger: FastifyBaseLogger) => PageYjsService;
  authBearerToken: string;
  environment?: string;
  nodeCredentials: NodeCredentialResolver | null;
  readPageLinks?: PageYjsHostOperationOptions["readPageLinks"];
  resolveContextAccess?: PageYjsHostOperationOptions["resolveContextAccess"];
  starSql?: PageBrowserRouteOptions["starSql"];
  pageAccess?: PageBrowserRouteOptions["resolveAccess"];
  resolveBrowserUser?: PageBrowserRouteOptions["resolveUser"];
  browserReads?: PageBrowserRouteOptions["reads"];
  resolveAgentId?: PageBrowserRouteOptions["resolveAgentId"];
  plannerReads?: PlannerRouteOptions["provider"];
  starredFolderOrder?: PlannerRouteOptions["starredFolderOrder"];
  onPageUpdated?: PageUpdatedObserver;
}

export function registerPageYjsRoutes(
  app: FastifyInstance,
  options: PageYjsRouteOptions,
): void {
  const service = options.createService(app.log);
  registerPageYjsHostOperationRoutes(app, {
    service,
    readPageLinks: options.readPageLinks,
    resolveContextAccess: options.resolveContextAccess,
    authBearerToken: options.authBearerToken,
    environment: options.environment,
    nodeCredentials: options.nodeCredentials,
  });
  if (options.resolveBrowserUser) {
    if (!options.browserReads) {
      throw new Error("Browser page reads are not configured");
    }
    registerPageBrowserRoutes(app, {
      service,
      starSql: options.starSql,
      onPageUpdated: options.onPageUpdated,
      reads: options.browserReads,
      resolveAccess: options.pageAccess,
      pageAccess: () => service.pageAccess(),
      resolveUser: options.resolveBrowserUser,
      resolveAgentId: options.resolveAgentId,
    });
    if (options.plannerReads) {
      if (!options.starredFolderOrder || !options.onPageUpdated) {
        throw new Error("Planner writes and page update notifications are not configured");
      }
      registerPlannerRoutes(app, {
        pageAccess: () => service.pageAccess(),
        starSql: options.starSql,
        resolveAccess: options.pageAccess,
        provider: options.plannerReads,
        starredFolderOrder: options.starredFolderOrder,
        onPageUpdated: options.onPageUpdated,
        resolveUser: options.resolveBrowserUser,
      });
    }
  }
  app.addHook("onClose", async () => service.close());
}
