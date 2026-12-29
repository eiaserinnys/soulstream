import Fastify from "fastify";
import { expect, it } from "vitest";
import { createLiveFolderProvider } from "../src/runtime/live_folder_route_provider.js";
import { registerFolderRoutes } from "../src/folders/folder_routes.js";
import { broadcastCatalogDelta } from "../src/runtime/catalog_delta_broadcaster.js";

it("keeps a visible person's home private to that request, even for admins", async () => {
  const sql = async (parts: TemplateStringsArray, email?: string) => {
    if (parts.join("").includes("user_email_aliases")) {
      expect(email).toBe("alias@example.org");
      return [{ id: "mine" }];
    }
    return [
      ...["mine","other"].map(id => ({ id, name:id, kind:"home", home_user_id:"private" })),
      {id:"ordinary",name:"Project",kind:"normal"},
    ];
  };
  const provider = createLiveFolderProvider({ resolveSql: async () => sql as never, close: async () => {} });
  const app = Fastify();
  let restricted = false;
  let user: string | null = " Alias@example.org ";
  registerFolderRoutes(app, { provider, nodeCredentials:null, resolveDashboardUserId: () => user,
    accessProvider:{resolveAccess: () => ({ restricted, allowedFolderIds:["other"] })} });
  const read = async (headers = {}) => (await app.inject({url:"/api/folders?sessions=false",headers})).json();
  const response = await read();
  expect(response.homeFolderId).toBe("mine");
  expect(response.folders.map((f:{kind:string})=>f.kind)).toEqual(["home","home","normal"]);
  expect(JSON.stringify(response)).not.toContain("private");
  expect((await read({"x-soulstream-agent-session-id":"agent"})).homeFolderId).toBeNull();
  restricted = true;
  expect((await read()).homeFolderId).toBeNull();
  user = null;
  restricted = false;
  expect((await read()).homeFolderId).toBeNull();
  const events: unknown[] = [];
  await broadcastCatalogDelta(provider, {append:(event:unknown)=>events.push(event)} as never, {});
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({folders:[{kind:"home"},{kind:"home"},{id:"ordinary"}]});
  expect(JSON.stringify(events)).not.toMatch(/homeFolderId|folderLevels|folderRootLevel|home_user_id|private/);
  await app.close();
});
