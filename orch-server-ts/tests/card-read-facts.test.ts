import { expect, it } from "vitest";
import { projectCardBoardSessions, type BoardSession, type BoardFacts } from "../src/session/card_board_connections.js";
import { projectDetachSummary } from "../src/cards/detach_agents.js";
import { questionsFromFacts } from "../src/cards/card_attachment_projection.js";

it("rejects ineligible admins and isolates profile grants from personal grants", () => {
  const base: BoardSession = { session_id:"admin", session_type:null, metadata:[{type:"persistent_session",value:{enabled:true}}],
    folder_id:"f", team:false, agent_id:"agent", owner:"u", is_admin:true, disabled:false };
  const sessions = [base, {...base,session_id:"disabled",disabled:true}, {...base,session_id:"llm",session_type:"llm"},
    {...base,session_id:"temporary",metadata:[]}, {...base,session_id:"team",team:true},
    {...base,session_id:"personal",is_admin:false}];
  const facts: BoardFacts = { folders:[{id:"f",kind:"normal",parent_folder_id:null,home_user_id:null}],
    profiles:[{agent_id:"agent",principal_id:"u",admin:false}],
    grants:[{principal:"u",team:true,role_id:"role",resource_id:"f",level:"edit"}] };
  expect(projectCardBoardSessions("f",sessions,facts)).toEqual(new Set(["admin","team"]));
  expect(projectCardBoardSessions("f",[],facts)).toEqual(new Set());
  facts.grants.push({principal:"u",team:true,role_id:"blocked",resource_id:null,effect:"deny"});
  expect(projectCardBoardSessions("f",sessions,facts)).toEqual(new Set(["admin"]));
});

it("counts pending assignment, fresh stops and retries separately", () => {
  const card = {assignee_kind:"agent" as const};
  expect(projectDetachSummary(card,[])).toEqual({attached:1,toStop:0,stopUnconfirmed:0});
  expect(projectDetachSummary(card,[{retry:true,stop:true},{retry:false,stop:true},{retry:false,stop:false}]))
    .toEqual({attached:2,toStop:1,stopUnconfirmed:1});
});

it("preserves legacy question links and defaults old null fields", () => {
  const attachments = [{type:"link",label:"old",url:"https://example.org"}];
  expect(questionsFromFacts([{attachments,options:null,revision:null}],new Map(),new Set()))
    .toEqual([{attachments,options:null,option_details:[],kind:"choice",revision:1}]);
});
