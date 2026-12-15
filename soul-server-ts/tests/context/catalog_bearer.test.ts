import Fastify from "fastify";
import { createHmac } from "node:crypto";
import { expect, it } from "vitest";
import { registerMarkdownDocumentHttpRoutes } from "../../src/catalog/markdown_document_http_route.js";
import { registerBoardItemHttpRoutes } from "../../src/catalog/board_item_http_route.js";
it("requires service authentication even with signed dashboard cookies", async () => {
  const app = Fastify();
  const config = {
    service: {} as never,
    auth: {
      authBearerToken: "service",
      jwtSecret: "test",
      dashboardAuthEnabled: true,
      environment: "production" as const,
    },
  };
  registerMarkdownDocumentHttpRoutes(app, config);
  registerBoardItemHttpRoutes(app, config);
  for (const route of [
    { method: "POST", url: "/api/markdown-documents" },
    { method: "PATCH", url: "/api/board-items/item/folder" },
  ] as const) {
    for (const sub of ["active", "disabled"]) {
      const data = [{ alg: "HS256" }, { sub }]
        .map((x) => Buffer.from(JSON.stringify(x)).toString("base64url"))
        .join(".");
      const cookie =
        "soul_dashboard_auth=" +
        data +
        "." +
        createHmac("sha256", "test").update(data).digest("base64url");
      expect(
        (await app.inject({ ...route, headers: { cookie }, payload: {} }))
          .statusCode,
      ).toBe(401);
    }
    expect(
      (
        await app.inject({
          ...route,
          headers: { authorization: "Bearer service" },
          payload: {},
        })
      ).statusCode,
    ).toBe(422);
  }
  await app.close();
});
