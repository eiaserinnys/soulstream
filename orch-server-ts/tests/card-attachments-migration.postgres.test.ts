import {expect,it} from "vitest";
import {createPagePostgresHarness} from "./page/page_postgres_harness.js";
// Same disposable, empty test database as card workflow integration tests.
it("current schema defaults new cards' attachments to [] and rejects NULL",async()=>{
 const h=await createPagePostgresHarness({currentSchema:true});
 try {
  await h.sql`INSERT INTO folders(id,name) VALUES ('f','test')`;
  await h.sql`INSERT INTO cards(id,folder_id,position_key,title,request) VALUES ('with-request','f','a','旧','原文')`;
  await h.sql`INSERT INTO cards(id,folder_id,position_key,title) VALUES ('new','f','b','新')`;
  const rows=await h.sql`SELECT id,request,attachments FROM cards ORDER BY id`;
  expect(rows.map(row=>row.attachments)).toEqual([[],[]]);expect(rows.find(row=>row.id==='with-request')?.request).toBe('原文');
  await expect(h.sql`UPDATE cards SET attachments=NULL WHERE id='new'`).rejects.toMatchObject({code:'23502'});
 }finally{await h.cleanup();}
},60000);
