import { expect, it, vi } from "vitest";
import { cardHandlers } from "../src/mcp/card_handlers.js";
import { recurringJobHandlers } from "../src/mcp/recurring_job_handlers.js";
import { persistentDefaultsHandlers } from "../src/mcp/persistent_defaults_handlers.js";
import { settingsApiHandlers } from "../src/mcp/settings_api_handlers.js";
import { ownerScope } from "../src/mcp/owner_access.js";
import type { McpHostOptions } from "../src/mcp/types.js";

it("allows card reads without a person and attributes personal tools only to the requesting Admin", async () => {
  const context = {principal:"internal" as const,callerSessionId:"team",nodeId:"node"};
  const getCard = vi.fn(async () => ({card:{title:"Team work"}}));
  const list = vi.fn(async () => []);
  const put = vi.fn(async () => ({}));
  const inject = vi.fn();
  const caller = {team:true,ownerEmail:"",callerInfo:{source:"agent"},access:{restricted:false,allowedFolderIds:[]}};
  const options = {
    app:{inject},resolveOwnerAccess:vi.fn(), resolveSessionOwner:async()=>caller,
    cards:{provider:{listFolders:async()=>[]},cardServiceProvider:async()=>({mcpRead:{getCard}})},
    recurringJobs:{service:{list}},persistentDefaults:{resolveCaller:async()=>caller,service:{put}},
  } as unknown as McpHostOptions;
  const scoped = await ownerScope(options,context);
  await cardHandlers.get_card(scoped,{card_id:"example-card"},context);
  expect(getCard).toHaveBeenCalledOnce();
  const jobs = () => recurringJobHandlers.list_recurring_jobs(options,{},context);
  const settings = () => persistentDefaultsHandlers.update_persistent_session_defaults(options,{expected_version:1,value:{}},context);
  for (const result of [await jobs(),await settings(),await settingsApiHandlers.call_settings_api(options,{},context)]) {
    expect(result).toMatchObject({isError:true,content:[{text:expect.stringContaining("person must ask")}]});
  }
  expect(list).not.toHaveBeenCalled();
  expect(put).not.toHaveBeenCalled();
  expect(inject).not.toHaveBeenCalled();
  caller.ownerEmail="admin@example.test";
  await jobs();
  await settings();
  expect(list).toHaveBeenCalledWith(expect.objectContaining({actorId:"team",ownerEmail:caller.ownerEmail}),false);
  expect(put).toHaveBeenCalledWith(expect.objectContaining({updatedBy:caller.ownerEmail}));
});
