import type { FastifyInstance } from "fastify";
import { startProfile } from "../../../packages/runtime-profile.mjs";

export function profileHttp(app: FastifyInstance, service: "soul" | "mcp" = "soul") {
  const profile = startProfile(service);
  if (!profile) return;
  app.addHook("onResponse", (request, reply, done) => {
    profile.record(request.method, request.routeOptions.url, reply.elapsedTime);
    done();
  });
  app.addHook("onClose", async () => { profile.stop(); });
}
