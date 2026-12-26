import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import Fastify, { type FastifyRequest } from "fastify";
import { expect, it } from "vitest";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";
import { configWith } from "./orch_test_config.js";
import {
  createIdentityAwareAdminUsersRepository,
} from "../src/runtime/live_admin_users_route_provider.js";
import { createLiveDashboardAccessProvider } from "../src/runtime/live_dashboard_access_provider.js";
import { registerFolderRoutes } from "../src/folders/folder_routes.js";
import { createSessionResourceAccessProvider } from "../src/session/session_resource_access.js";
import { resolverFor } from "./sql_test_helpers.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { FolderContentRepository } from "../src/board/folder_content_repository.js";
import { registerMarkdownDocumentRoutes } from "../src/board/markdown_document_routes.js";
import { CardMcpReadService } from "../src/cards/card_mcp_read.js";

it("filters home lists and direct reads for each member and the Admin", async () => {
  const { sql, cleanup } = await openIsolatedPostgres();
  const app = Fastify();
  try {
    const people = await sql`INSERT INTO users(email,is_admin) VALUES
      ('alice@example.test',false),('bob@example.test',false),('admin@example.test',true) RETURNING id,email,is_admin`;
    const [rootRole] = await sql`INSERT INTO roles(name) VALUES ('Root manager') RETURNING id`;
    await sql`INSERT INTO role_entries(role_id,resource_kind,level)
      VALUES (${rootRole!.id},'folder_root','manage')`;
    await sql`INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT ${rootRole!.id},'user',id FROM users WHERE email='bob@example.test'`;
    const live = sql as unknown as LivePostgresSql;
    const sqlResolver = resolverFor(live);
    const adapted = createFolderContentSqlAdapter(live);
    const cards = new CardControlPlaneService(adapted, { appendEventTx: async () => 0 });
    const reads = new CardMcpReadService(adapted);
    const docs = new FolderContentRepository(sqlResolver);
    const homes = [];
    for (const person of people.slice(0,2)) {
      const id = person.email.split("@")[0];
      await sql`INSERT INTO folders(id,name,kind,home_user_id) VALUES (${id},${id},'home',${person.id})`;
      await sql`INSERT INTO sessions(session_id,folder_id,created_by_user_id) VALUES (${id},${id},${person.id})`;
      await sql`INSERT INTO markdown_documents(id,folder_id,title) VALUES (${id},${id},${id})`;
      const card = await cards.createCard({actorKind:"user",actorSessionId:null,actorUserId:person.id,
        folderId:id,title:id,request:"Test"});
      homes.push({id,cardId:card.operation.target_id});
    }
    const listFolders = async () => sql<{id:string;name:string}[]>`SELECT id,name FROM folders`;
    let viewer = "";
    const accessProvider = createLiveDashboardAccessProvider({
      repository:createIdentityAwareAdminUsersRepository({sqlResolver}),nodeCredentials:null,
      configProvider:configWith({environment:"production",dashboard_admin_password:"password"}),
      jwt:{issueToken:async()=>"",verifyToken:async()=>({email:viewer})},
    });
    registerFolderRoutes(app,{accessProvider,provider:{listFolders,listSessionAssignments:async()=>({})},
      nodeCredentials:null,cardServiceProvider:async()=>cards});
    registerMarkdownDocumentRoutes(app,{accessProvider,serviceProvider:()=>{throw new Error("read only")},provider:{listFolders,
      getMarkdownDocument:docs.getMarkdownDocument.bind(docs),
      listMarkdownDocuments:docs.listMarkdownDocuments.bind(docs)} as never});
    const resource = createSessionResourceAccessProvider({accessProvider,repository:{
      listFoldersForAccess:listFolders,getSessionAccessRecord:async sessionId=>{
        const [row] = await sql`SELECT folder_id,created_by_user_id FROM sessions WHERE session_id=${sessionId}`;
        return row ? {sessionId,folderId:row.folder_id,creator:row.created_by_user_id} : null;
      }}});
    const headers = {cookie:"soul_dashboard_auth=fixture"};
    const request = {headers,method:"GET"} as FastifyRequest;
    for (const person of people) {
      viewer = person.email;
      const access = await accessProvider.resolveAccess(request);
      if (viewer === "bob@example.test") expect(access.policy?.allows(null, "manage")).toBe(true);
      const allowed = access.restricted ? [...access.allowedFolderIds] : null;
      const filters = sql.json(allowed ? {visible_folder_ids:allowed} : {});
      const sessions = await sql`SELECT session_id FROM session_get_all(${filters})`;
      const folders = (await app.inject({url:"/api/folders",headers})).json().folders;
      const documents = (await app.inject({url:"/api/markdown-documents",headers})).json().documents;
      const listed = await reads.listCards({all:true},allowed);
      for (const {id,cardId} of homes) {
        const visible = person.is_admin || viewer === id+"@example.test";
        for (const rows of [folders,documents,listed.cards]) {
          expect(rows.some((row:{id:string})=>row.id===(rows===listed.cards?cardId:id))).toBe(visible);
        }
        expect(sessions.some(row=>row.session_id===id)).toBe(visible);
        expect((await app.inject({url:"/api/markdown-documents/"+id,headers})).statusCode).toBe(visible?200:403);
        for (const read of [
          ()=>resource.requireFolderAccess({request,folderId:id}),
          ()=>resource.requireSessionAccess({request,sessionId:id}),
          ()=>reads.getCard(cardId,{},allowed),
        ]) {
          if (visible) await read();
          else await expect(read()).rejects.toThrow();
        }
      }
    }
  } finally {
    await app.close();
    await cleanup();
  }
});
