import { describe, expect, it } from "vitest";

import {
  DISCONNECTED_SESSION_CACHE_TTL_MS,
  PerNodeSessionCache,
  TERMINAL_SESSION_CACHE_TTL_MS,
} from "../src/index.js";

describe("PerNodeSessionCache retention", () => {
  it("preserves a newer central report over an already-running DB seed", () => {
    const cache = new PerNodeSessionCache();
    cache.upsertFromSessionUpdated({nodeId:"n",connectionId:"c",message:{agent_session_id:"pas",status:"running",persistent_report:[]},nowMs:100});
    cache.patchPersistentReport("pas", [{key:"new",title:"최신 보고"}], 300);
    cache.seedNodeSessions({nodeId:"n",connectionId:"c",sessions:[{agent_session_id:"pas",status:"running",persistent_report:[]}],snapshotStartedAtMs:200,nowMs:400});
    expect(cache.findSession("pas")?.payload.persistent_report).toEqual([{key:"new",title:"최신 보고"}]);
  });
  it("keeps central reports through worker status patches and accepts an empty board", () => {
    const cache=new PerNodeSessionCache();
    cache.upsertFromSessionUpdated({nodeId:'n',connectionId:'c',message:{agent_session_id:'pas',status:'running'},nowMs:1});
    cache.patchPersistentReport('pas',[{key:'r',title:'보고'}]);
    cache.upsertFromSessionUpdated({nodeId:'n',connectionId:'c',message:{agent_session_id:'pas',status:'completed'},nowMs:2});
    expect(cache.findSession('pas')?.payload.persistent_report).toEqual([{key:'r',title:'보고'}]);
    cache.patchPersistentReport('pas',[]);
    expect(cache.findSession('pas')?.payload.persistent_report).toEqual([]);
  });
  it("keeps a nested question thread through the cache payload whitelist and report patches", () => {
    const cache=new PerNodeSessionCache();
    const entry={key:'cq_q1',title:'질문',question_thread:[{id:'c1',question_id:'q1',author_kind:'user',body:'되묻기',created_at:'2026-11-12T00:00:00.000Z',session_id:'s'}]};
    cache.upsertFromSessionUpdated({nodeId:'n',connectionId:'c',message:{agent_session_id:'pas',status:'running',persistent_report:[entry]},nowMs:1});
    expect(cache.findSession('pas')?.payload.persistent_report).toEqual([entry]);
    cache.patchPersistentReport('pas',[entry],2);
    expect(cache.findSession('pas')?.payload.persistent_report).toEqual([entry]);
  });
  it("seeds durable DB sessions without overwriting newer WebSocket state", () => {
    const cache = new PerNodeSessionCache();
    cache.upsertFromSessionUpdated({
      nodeId: "node-a",
      connectionId: "connection-a",
      message: {
        agent_session_id: "session-live",
        status: "running",
        display_name: "new wire state",
      },
      nowMs: 200,
    });

    cache.seedNodeSessions({
      nodeId: "node-a",
      connectionId: "connection-a",
      sessions: [
        {
          agent_session_id: "session-live",
          status: "interrupted",
          display_name: "stale DB state",
        },
        {
          agent_session_id: "session-db-only",
          status: "completed",
          display_name: "DB only",
        },
      ],
      snapshotStartedAtMs: 100,
      nowMs: 300,
    });

    expect(cache.findSession("session-live")?.payload).toMatchObject({
      status: "running",
      display_name: "new wire state",
    });
    expect(cache.findSession("session-db-only")?.payload).toMatchObject({
      status: "completed",
      display_name: "DB only",
    });
  });

  it("waits for the existing session cache to observe a node session", async () => {
    const cache = new PerNodeSessionCache();
    const observed = cache.waitForSession({
      nodeId: "node-a",
      agentSessionId: "session-a",
      timeoutMs: 50,
    });

    cache.upsertFromSessionCreated({
      nodeId: "node-a",
      connectionId: "connection-a",
      message: {
        type: "session_created",
        session: {
          agent_session_id: "session-a",
          status: "running",
        },
      },
      nowMs: 1_000,
    });

    await expect(observed).resolves.toBe(true);
  });

  it("does not create a second lookup path when the session cache has no match", async () => {
    const cache = new PerNodeSessionCache();

    await expect(cache.waitForSession({
      nodeId: "node-a",
      agentSessionId: "session-a",
      timeoutMs: 0,
    })).resolves.toBe(false);
  });

  it("keeps running through a status-less create ACK and last-message effect", () => {
    const cache = new PerNodeSessionCache();
    cache.upsertFromSessionCreated({
      nodeId: "node-a",
      connectionId: "connection-a",
      message: {
        type: "session_created",
        session: { agent_session_id: "session-a", status: "running" },
      },
      nowMs: 1_000,
    });

    cache.upsertFromCommandAck({
      nodeId: "node-a",
      connectionId: "connection-a",
      response: { type: "session_created", agentSessionId: "session-a" },
      nowMs: 1_001,
    });
    cache.upsertFromSessionUpdated({
      nodeId: "node-a",
      connectionId: "connection-a",
      message: {
        type: "session_updated",
        agentSessionId: "session-a",
        last_message: { type: "user_message", preview: "hello" },
      },
      nowMs: 1_002,
    });

    expect(cache.findSession("session-a")).toMatchObject({
      status: "running",
      payload: expect.objectContaining({
        status: "running",
        last_message: { type: "user_message", preview: "hello" },
      }),
    });
  });

  it("keeps terminal enrichment during the grace window then removes both indexes", () => {
    const cache = new PerNodeSessionCache();
    cache.upsertFromSessionUpdated({
      nodeId: "node-a",
      connectionId: "connection-a",
      message: {
        agent_session_id: "session-a",
        status: "completed",
        display_name: "Finished session",
      },
      nowMs: 1_000,
    });

    expect(cache.sweepExpired(1_000 + TERMINAL_SESSION_CACHE_TTL_MS - 1))
      .toEqual({ terminalSessions: 0, disconnectedSessions: 0, total: 0 });
    cache.upsertFromEventRelay({
      nodeId: "node-a",
      connectionId: "connection-a",
      message: {
        type: "event",
        agentSessionId: "session-a",
        event: { id: 42, type: "assistant_message" },
      },
      nowMs: 1_000 + TERMINAL_SESSION_CACHE_TTL_MS - 1,
    });
    expect(cache.findSession("session-a")).toMatchObject({
      status: "completed",
      lastEventId: 42,
    });

    expect(cache.sweepExpired(1_000 + 2 * TERMINAL_SESSION_CACHE_TTL_MS))
      .toEqual({ terminalSessions: 1, disconnectedSessions: 0, total: 1 });
    expect(cache.findSession("session-a")).toBeUndefined();
    expect(cache.getSessionsForNode("node-a")).toEqual([]);
    expect(cache.getStats()).toEqual({ nodes: 0, sessions: 0 });
  });

  it("removes disconnected sessions only after the 24 hour retention window", () => {
    const cache = new PerNodeSessionCache();
    cache.replaceNodeSessions({
      nodeId: "node-a",
      connectionId: "connection-a",
      sessions: [{ agentSessionId: "session-a", status: "running" }],
      nowMs: 1_000,
    });
    cache.markNodeDisconnected("node-a", 2_000);

    expect(cache.sweepExpired(2_000 + DISCONNECTED_SESSION_CACHE_TTL_MS - 1).total)
      .toBe(0);
    expect(cache.sweepExpired(2_000 + DISCONNECTED_SESSION_CACHE_TTL_MS))
      .toEqual({ terminalSessions: 0, disconnectedSessions: 1, total: 1 });
    expect(cache.getStats()).toEqual({ nodes: 0, sessions: 0 });
  });

  it("keeps reconciliation status updates on the existing cached connection", () => {
    const cache = new PerNodeSessionCache();
    cache.replaceNodeSessions({
      nodeId: "node-a",
      connectionId: "connection-a",
      sessions: [{ agent_session_id: "session-a", status: "running" }],
      nowMs: 1_000,
    });
    cache.markNodeDisconnected("node-a", 2_000);

    cache.patchReconciledSessionStatus({
      nodeId: "node-a",
      agentSessionId: "session-a",
      status: "interrupted",
      nowMs: 3_000,
    });

    expect(cache.findSession("session-a")).toMatchObject({
      nodeId: "node-a",
      connectionId: "connection-a",
      fresh: false,
      disconnectedAtMs: 2_000,
      updatedAtMs: 3_000,
      status: "interrupted",
      payload: { status: "interrupted" },
    });
  });

  it("expires interrupted sessions with the shared terminal retention window", () => {
    const cache = new PerNodeSessionCache();
    cache.upsertFromSessionUpdated({
      nodeId: "node-a",
      connectionId: "connection-a",
      message: { agent_session_id: "session-a", status: "interrupted" },
      nowMs: 1_000,
    });

    expect(cache.sweepExpired(1_000 + TERMINAL_SESSION_CACHE_TTL_MS))
      .toEqual({ terminalSessions: 1, disconnectedSessions: 0, total: 1 });
  });

  it("projects repeated updates onto a bounded serialization payload whitelist", () => {
    const cache = new PerNodeSessionCache();
    for (let index = 0; index < 100; index += 1) {
      cache.upsertFromSessionUpdated({
        nodeId: "node-a",
        connectionId: "connection-a",
        message: {
          agent_session_id: "session-a",
          status: "running",
          display_name: `Session ${index}`,
          caller_source: "browser",
          model_preset: "codex-5.6-quebec",
          model: "gpt-5.6-sol",
          [`unknown_${index}`]: "x".repeat(1_000),
        },
        nowMs: index,
      });
    }

    const session = cache.findSession("session-a");
    expect(session?.payload).toMatchObject({
      agent_session_id: "session-a",
      status: "running",
      display_name: "Session 99",
      caller_source: "browser",
      model_preset: "codex-5.6-quebec",
      model: "gpt-5.6-sol",
    });
    expect(Object.keys(session?.payload ?? {}).some((key) => key.startsWith("unknown_")))
      .toBe(false);
    expect(JSON.stringify(session?.payload).length).toBeLessThan(400);
    expect(cache.getStats()).toEqual({ nodes: 1, sessions: 1 });
  });

  it("keeps the owner node when another node relays a schedule update", () => {
    const cache = new PerNodeSessionCache();
    cache.upsertFromSessionUpdated({
      nodeId: "owner-node",
      connectionId: "owner-connection",
      message: { agent_session_id: "session-a", status: "running" },
      nowMs: 1_000,
    });

    cache.upsertFromEventRelay({
      nodeId: "other-node",
      connectionId: "other-connection",
      message: {
        type: "event",
        agentSessionId: "session-a",
        event: { id: 77, type: "claude_runtime_schedule_updated" },
      },
      nowMs: 2_000,
    });

    expect(cache.findSession("session-a")).toMatchObject({
      nodeId: "owner-node",
      connectionId: "owner-connection",
      status: "running",
      lastEventId: 77,
      updatedAtMs: 2_000,
      payload: { last_event_id: 77 },
    });
    expect(cache.getSessionsForNode("other-node")).toEqual([]);
  });
});
