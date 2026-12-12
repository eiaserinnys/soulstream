import { describe, expect, it } from "vitest";

import { classifyRouteFamily, resolveProductionRouteAuthRequirement } from "../../src/index.js";

const CLIENT_PAGE_API_INVENTORY = {
  "soul-ui/v3": [
    ["GET", "/api/pages"],
    ["GET", "/api/pages/search"],
    ["GET", "/api/pages/{pageId}"],
    ["GET", "/api/pages/{pageId}/backlinks"],
    ["GET", "/api/pages/{pageId}/session-defaults"],
    ["POST", "/api/pages/block-transfers"],
    ["POST", "/api/pages/{pageId}/operations"],
    ["PATCH", "/api/pages/{pageId}/starred"],
  ],
  "soul-app": [
    ["GET", "/api/pages/{pageId}"],
    ["GET", "/api/pages/{pageId}/backlinks"],
    ["POST", "/api/pages/block-transfers"],
    ["POST", "/api/pages/{pageId}/operations"],
    ["PATCH", "/api/pages/{pageId}/starred"],
  ],
} as const;

const PAGE_YDOC_INFRASTRUCTURE = [
  ["POST", "/api/page-yjs/host/{operation}"],
] as const;

describe("active Page API client inventory", () => {
  const toFastifyPath = (path: string) => path.replace(/\{([^}/]+)\}/g, ":$1");
  const requirement = (method: string, path: string) =>
    resolveProductionRouteAuthRequirement({ method, routeUrl: toFastifyPath(path) });

  it.each(Object.entries(CLIENT_PAGE_API_INVENTORY))(
    "keeps every %s Page API declared as authenticated",
    (_client, routes) => {
      for (const [method, path] of routes) {
        expect(classifyRouteFamily(path)).toBe("page_yjs");
        expect(requirement(method, path)).toBe(true);
      }
    },
  );

  it("keeps the canonical Page Y.Doc host mutation route", () => {
    for (const [method, path] of PAGE_YDOC_INFRASTRUCTURE) {
      expect(classifyRouteFamily(path)).toBe("page_yjs");
      expect(requirement(method, path)).toBeDefined();
    }
  });

  it("does not restore the retired generic block browser routes", () => {
    expect(requirement("GET", "/api/blocks/search")).toBeUndefined();
    expect(requirement("GET", "/api/blocks/{blockId}")).toBeUndefined();
  });
});
