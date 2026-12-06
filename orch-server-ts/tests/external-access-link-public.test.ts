/**
 * card #1457 — the public access link surface, route level.
 *
 * The five `/x` routes carry the key in the path and turn it into the only
 * identity. This suite drives them with fakes to pin the entrance judgment
 * (credential -> kind -> permission), the fixed error bodies and headers, the
 * message/status/history/stop contracts, and the long poll's wake. Credential
 * failures, lifetime, and history projection are pinned against the real store
 * in the postgres sibling.
 */
import Fastify, { type FastifyInstance } from "fastify";
import { describe, expect, it, vi } from "vitest";

import {
  hashExternalAccessKey,
  type ExternalAccessGrant,
} from "../src/external_access/external_access_grant_repository.js";
import { ExternalAccessTokenBucket } from "../src/external_access/external_access_token_bucket.js";
import { ExternalReplySignal } from "../src/external_access/external_reply_signal.js";
import {
  EXTERNAL_READ_RATE_PER_MINUTE,
  EXTERNAL_SEND_RATE_PER_MINUTE,
  type AdmitExternalInputResult,
  type ExternalRequestStatus,
  type ReadExternalRequestStatusResult,
} from "../src/external_access/external_input_service.js";
import {
  registerExternalAccessPublicRoutes,
  type ExternalAccessPublicRouteOptions,
} from "../src/external_access/public_link_routes.js";
import { RuntimeSessionEventHub } from "../src/runtime/session_event_hub.js";
import { expectLinkHeaders, withApp } from "./external-access-link-public-test-helpers.js";

const PUBLIC_URL = "https://soulstream.example.test";
const SESSION_ID = "link-public-session";
const KEY = "ssxl_aaaaaaaaaaaaaaaaaaaaaa_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function linkGrant(overrides: Partial<ExternalAccessGrant> = {}): ExternalAccessGrant {
  return {
    id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
    kind: "link",
    owner_email: "owner@example.com",
    label: "외부 링크",
    target_session_id: SESSION_ID,
    permissions: ["send", "read_own", "read_history", "control"],
    auth_mode: "key",
    key_hash: hashExternalAccessKey(KEY),
    signing_secret: null,
    preamble: null,
    expires_at: new Date("2026-12-01T00:00:00.000Z"),
    revoked_at: null,
    created_at: new Date("2026-11-01T00:00:00.000Z"),
    last_used_at: null,
    ...overrides,
  };
}

function statusFixture(overrides: Partial<ExternalRequestStatus> = {}): ExternalRequestStatus {
  return {
    request_id: "request-1",
    status: "accepted",
    replies: [],
    session: { state: "running" },
    ...overrides,
  };
}

type FakeState = {
  resolveGrant: ReturnType<typeof vi.fn>;
  admit: ReturnType<typeof vi.fn>;
  readStatus: ReturnType<typeof vi.fn>;
  touchLastUsedAt: ReturnType<typeof vi.fn>;
  loadHistory: ReturnType<typeof vi.fn>;
  stopSession: ReturnType<typeof vi.fn>;
  bucket: ExternalAccessTokenBucket;
  eventHub: RuntimeSessionEventHub;
  replySignal: ExternalReplySignal;
};

function createFakeState(overrides: Partial<FakeState> = {}): FakeState {
  const grant = linkGrant();
  return {
    resolveGrant: vi.fn(async (rawKey: string) =>
      rawKey === KEY
        ? { ok: true as const, grant }
        : { ok: false as const, code: "unauthorized" as const, status: 401 as const }),
    admit: vi.fn(async (_grant: ExternalAccessGrant, input: { text: string; request_id?: string }) => ({
      ok: true as const,
      request_id: input.request_id ?? "generated-request",
      status: "accepted" as const,
    })),
    readStatus: vi.fn(async (): Promise<ReadExternalRequestStatusResult> => ({
      ok: true,
      status: statusFixture(),
    })),
    touchLastUsedAt: vi.fn(async () => {}),
    loadHistory: vi.fn(async () => ({
      items: [
        {
          item: {
            id: "0:1",
            kind: "user",
            text: "안녕하세요",
            at: "2026-11-01T00:00:00.000Z",
            attachments: [],
          },
        },
      ],
    })),
    stopSession: vi.fn(async () => "stopped" as const),
    bucket: new ExternalAccessTokenBucket(),
    eventHub: new RuntimeSessionEventHub(),
    replySignal: new ExternalReplySignal(),
    ...overrides,
  };
}

function createApp(
  state: FakeState,
  extra: Partial<ExternalAccessPublicRouteOptions> = {},
): FastifyInstance {
  const app = Fastify();
  registerExternalAccessPublicRoutes(app, {
    sql: (async () => [{ display_name: "링크 대상", agent_id: "agent-q" }]) as never,
    publicUrl: `${PUBLIC_URL}/`,
    grants: {
      resolveGrant: state.resolveGrant as never,
      touchLastUsedAt: state.touchLastUsedAt as never,
    },
    inputService: {
      admit: state.admit as never,
      readExternalRequestStatus: state.readStatus as never,
    },
    history: { load: state.loadHistory as never },
    stopSession: state.stopSession as never,
    tokenBucket: state.bucket,
    eventHub: state.eventHub,
    replySignal: state.replySignal,
    ...extra,
  });
  return app;
}


function grantApp(permissions: ExternalAccessGrant["permissions"]): FastifyInstance {
  const grant = linkGrant({ permissions });
  return createApp(createFakeState({
    resolveGrant: vi.fn(async () => ({ ok: true as const, grant })),
  }));
}

const messagesUrl = `/x/${KEY}/messages`;

describe("external access public link routes", () => {
  it("serves text guidance by default and JSON on Accept, with only allowed actions", async () => {
    const state = createFakeState();
    await withApp(createApp(state), async (app) => {
      const text = await app.inject({ method: "GET", url: `/x/${KEY}` });
      expect(text.statusCode).toBe(200);
      expectLinkHeaders(text);
      expect(text.headers["content-type"]).toContain("text/plain");
      expect(text.body).toContain("링크 대상");
      expect(text.body).toContain(`${PUBLIC_URL}/x/${KEY}/messages`);
      expect(text.body).toContain("-H 'Content-Type: application/json'");
      expect(text.body).toContain(`${PUBLIC_URL}/x/${KEY}/messages/<request_id>?wait=25`);
      expect(text.body).toContain(`${PUBLIC_URL}/x/${KEY}/history?limit=50`);
      expect(text.body).toContain(`${PUBLIC_URL}/x/${KEY}/stop`);
      expect(state.touchLastUsedAt).not.toHaveBeenCalled();

      const json = await app.inject({
        method: "GET",
        url: `/x/${KEY}`,
        headers: { accept: "application/json" },
      });
      expect(json.statusCode).toBe(200);
      expect(json.headers["content-type"]).toContain("application/json");
      const body = json.json() as { permissions: string[]; actions: Array<{ name: string }> };
      expect(body.permissions).toEqual(["send", "read_own", "read_history", "control"]);
      expect(body.actions.map((action) => action.name)).toEqual(body.permissions);
    });

    await withApp(grantApp(["send"]), async (limited) => {
      const response = await limited.inject({ method: "GET", url: `/x/${KEY}` });
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain("허용된 동작: send");
      for (const absent of ["/history", "/stop", "wait=25"]) {
        expect(response.body).not.toContain(absent);
      }
    });
  });

  it("refuses actions the link is not allowed to perform with one 403 body", async () => {
    await withApp(grantApp(["send"]), async (sendOnly) => {
      for (const request of [
        { method: "GET" as const, url: `${messagesUrl}/request-1` },
        { method: "GET" as const, url: `/x/${KEY}/history` },
        { method: "POST" as const, url: `/x/${KEY}/stop` },
      ]) {
        const response = await sendOnly.inject(request);
        expect(response.statusCode, request.url).toBe(403);
        expect(response.json()).toEqual({
          error: { code: "forbidden", message: "Action not permitted" },
        });
        expectLinkHeaders(response);
      }
      const send = await sendOnly.inject({
        method: "POST",
        url: messagesUrl,
        payload: { text: "안녕" },
      });
      expect(send.statusCode).toBe(202);
    });

    await withApp(grantApp(["read_own"]), async (readOnly) => {
      const response = await readOnly.inject({
        method: "POST",
        url: messagesUrl,
        payload: { text: "안녕" },
      });
      expect(response.statusCode).toBe(403);
    });
  });

  it("accepts a strict JSON body and maps admission outcomes", async () => {
    const state = createFakeState();
    await withApp(createApp(state), async (app) => {
      const accepted = await app.inject({
        method: "POST",
        url: messagesUrl,
        headers: { cookie: "session=ignored", authorization: "Bearer ignored" },
        payload: { text: "  안녕하세요  ", request_id: "my-request-1" },
      });
      expect(accepted.statusCode).toBe(202);
      expect(accepted.json()).toEqual({ request_id: "my-request-1", status: "accepted" });
      expectLinkHeaders(accepted);
      expect(state.admit).toHaveBeenCalledWith(
        expect.objectContaining({ id: linkGrant().id }),
        { text: "  안녕하세요  ", request_id: "my-request-1" },
      );

      const rejected: Array<{
        headers?: Record<string, string>;
        payload: unknown;
        status: number;
        error?: { code: string; message: string };
      }> = [
        { payload: { text: "안녕", unexpected: true }, status: 400 },
        {
          payload: { text: "   " },
          status: 400,
          error: { code: "empty_text", message: "text must not be empty" },
        },
        { headers: { "content-type": "application/json" }, payload: "{", status: 400 },
        {
          headers: { "content-type": "application/octet-stream" },
          payload: "binary",
          status: 415,
          error: {
            code: "unsupported_media_type",
            message: "Content-Type must be application/json",
          },
        },
        {
          headers: { "content-type": "application/json" },
          payload: JSON.stringify({ text: "x".repeat(300 * 1024) }),
          status: 413,
          error: { code: "payload_too_large", message: "Request body exceeds 256KiB" },
        },
      ];
      for (const { headers, payload, status, error } of rejected) {
        const response = await app.inject({
          method: "POST",
          url: messagesUrl,
          ...(headers ? { headers } : {}),
          payload: payload as never,
        });
        expect(response.statusCode, String(status)).toBe(status);
        expectLinkHeaders(response);
        if (error) {
          expect(response.json()).toEqual({ error });
        }
      }
    });

    const outcomes: Array<[AdmitExternalInputResult, number, string | null]> = [
      [{ ok: false, reason: "conflict" }, 409, null],
      [{ ok: false, reason: "invalid_request_id" }, 400, null],
      [{ ok: false, reason: "rate_limited", retry_after_seconds: 12 }, 429, "12"],
    ];
    for (const [outcome, status, retryAfter] of outcomes) {
      await withApp(createApp(createFakeState({ admit: vi.fn(async () => outcome) })), async (app) => {
        const response = await app.inject({
          method: "POST",
          url: messagesUrl,
          payload: { text: "안녕" },
        });
        expect(response.statusCode, JSON.stringify(outcome)).toBe(status);
        expectLinkHeaders(response);
        if (retryAfter !== null) {
          expect(response.headers["retry-after"]).toBe(retryAfter);
        }
      });
    }
  });

  it("returns status shapes, validates wait, and holds until a signal changes the status", async () => {
    let reads = 0;
    const changed = statusFixture({ session: { state: "idle" } });
    const bucket = new ExternalAccessTokenBucket();
    const take = vi.spyOn(bucket, "take");
    const state = createFakeState({
      bucket,
      readStatus: vi.fn(async (_grant: ExternalAccessGrant, requestId: string, options?: { consumeRate?: boolean }) => {
        if (options?.consumeRate !== false) {
          bucket.take(`read:${linkGrant().id}`, EXTERNAL_READ_RATE_PER_MINUTE);
        }
        if (requestId === "missing") {
          return { ok: false as const, reason: "not_found" as const };
        }
        reads += 1;
        return { ok: true as const, status: reads === 1 ? statusFixture() : changed };
      }),
    });
    await withApp(createApp(state), async (app) => {
      const simple = await app.inject({ method: "GET", url: `${messagesUrl}/request-1` });
      expect(simple.statusCode).toBe(200);
      expect(simple.json()).toEqual(statusFixture());
      expect(state.touchLastUsedAt).toHaveBeenCalledTimes(1);

      for (const wait of ["abc", "-1", "26", "1.5"]) {
        const invalid = await app.inject({
          method: "GET",
          url: `${messagesUrl}/request-1?wait=${wait}`,
        });
        expect(invalid.statusCode, wait).toBe(400);
        expectLinkHeaders(invalid);
      }

      const notFound = await app.inject({ method: "GET", url: `${messagesUrl}/missing` });
      expect(notFound.statusCode).toBe(404);
      expect(notFound.json()).toEqual({
        error: { code: "not_found", message: "Request not found" },
      });

      reads = 0;
      take.mockClear();
      const startedAt = Date.now();
      const pending = app.inject({ method: "GET", url: `${messagesUrl}/request-1?wait=25` });
      setTimeout(() => state.replySignal.notify(linkGrant().id, "request-1"), 50);
      const woken = await pending;
      const elapsed = Date.now() - startedAt;
      expect(woken.statusCode).toBe(200);
      expect(woken.json()).toEqual(changed);
      expect(elapsed).toBeGreaterThanOrEqual(900);
      expect(elapsed).toBeLessThan(5_000);
      expect(reads).toBeLessThanOrEqual(3);
      expect(state.touchLastUsedAt).toHaveBeenCalledTimes(2);
      expect(take).toHaveBeenCalledTimes(1);

      const stop = await app.inject({ method: "POST", url: `/x/${KEY}/stop` });
      expect(stop.statusCode).toBe(200);
      expect(take).toHaveBeenCalledWith(`send:${linkGrant().id}`, EXTERNAL_SEND_RATE_PER_MINUTE);
    });
  });

  it("keeps every long-poll re-read at least one second apart however many signals arrive", async () => {
    vi.useFakeTimers();
    try {
      const readTimes: number[] = [];
      const state = createFakeState({
        readStatus: vi.fn(async () => {
          readTimes.push(Date.now());
          await new Promise((resolve) => setTimeout(resolve, 50));
          return { ok: true as const, status: statusFixture() };
        }),
      });
      await withApp(createApp(state), async (app) => {
        const pending = app.inject({ method: "GET", url: `${messagesUrl}/request-1?wait=3` });
        const repeated = setInterval(
          () => state.replySignal.notify(linkGrant().id, "request-1"),
          10,
        );
        try {
          await vi.advanceTimersByTimeAsync(3_200);
        } finally {
          clearInterval(repeated);
        }
        const response = await pending;
        expect(response.statusCode).toBe(200);
        const holdReads = readTimes.slice(1);
        expect(holdReads.length).toBeLessThanOrEqual(4);
        expect(holdReads.length).toBeGreaterThan(0);
        for (let index = 1; index < readTimes.length; index += 1) {
          expect(readTimes[index]! - readTimes[index - 1]!).toBeGreaterThanOrEqual(1_000);
        }
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not hold for terminal status", async () => {
    const terminal = createApp(createFakeState({
      readStatus: vi.fn(async () => ({
        ok: true as const,
        status: statusFixture({ status: "completed", outcome: "replied" }),
      })),
    }));
    await withApp(terminal, async (app) => {
      const startedAt = Date.now();
      const response = await app.inject({ method: "GET", url: `${messagesUrl}/request-1?wait=25` });
      expect(response.statusCode).toBe(200);
      expect(Date.now() - startedAt).toBeLessThan(1_000);
      expect(response.json()).toMatchObject({ status: "completed", outcome: "replied" });
    });
  });

  it("loads history for the grant's target session and rejects invalid paging", async () => {
    const state = createFakeState();
    await withApp(createApp(state), async (app) => {
      const ok = await app.inject({ method: "GET", url: `/x/${KEY}/history` });
      expect(ok.statusCode).toBe(200);
      expect(state.loadHistory).toHaveBeenCalledWith({
        session_id: SESSION_ID,
        first_input_is_initial_instruction: false,
        creation_request: null,
        notices: [],
      });
      for (const query of ["limit=0", "limit=51", "limit=abc"]) {
        const invalid = await app.inject({ method: "GET", url: `/x/${KEY}/history?${query}` });
        expect(invalid.statusCode, query).toBe(400);
      }
    });
  });

  it("maps stop outcomes and returns a fixed 404 for unmatched /x paths", async () => {
    const outcomes: Array<[string, number, unknown]> = [
      ["stopped", 200, { ok: true }],
      ["not_running", 409, { error: { code: "not_running", message: "Session is not running" } }],
      ["unavailable", 503, {
        error: {
          code: "control_unavailable",
          message: "Session control is temporarily unavailable",
        },
      }],
    ];
    for (const [outcome, status, body] of outcomes) {
      const state = createFakeState({ stopSession: vi.fn(async () => outcome) });
      await withApp(createApp(state), async (app) => {
        const response = await app.inject({ method: "POST", url: `/x/${KEY}/stop` });
        expect(response.statusCode, outcome).toBe(status);
        expect(response.json()).toEqual(body);
        expectLinkHeaders(response);
        expect(state.touchLastUsedAt).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
      });
    }

    const throwing = createApp(createFakeState({
      stopSession: vi.fn(async () => { throw new Error("transport blew up"); }),
    }));
    await withApp(throwing, async (app) => {
      const response = await app.inject({ method: "POST", url: `/x/${KEY}/stop` });
      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain("transport blew up");
    });

    await withApp(createApp(createFakeState()), async (app) => {
      const missing: Array<{ method: "GET" | "POST" | "DELETE"; url: string }> = [
        { method: "GET", url: `/x/${KEY}/unknown` },
        { method: "POST", url: `/x/${KEY}/unknown` },
        { method: "GET", url: "/x" },
        { method: "DELETE", url: messagesUrl },
      ];
      for (const request of missing) {
        const response = await app.inject(request);
        expect(response.statusCode, `${request.method} ${request.url}`).toBe(404);
        expect(response.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
        expectLinkHeaders(response);
      }
    });
  });

  it("returns 429 with Retry-After when the read bucket is exhausted", async () => {
    const state = createFakeState({ bucket: new ExternalAccessTokenBucket({ now: () => 0 }) });
    await withApp(createApp(state), async (app) => {
      for (let attempt = 0; attempt < EXTERNAL_READ_RATE_PER_MINUTE; attempt += 1) {
        const response = await app.inject({ method: "GET", url: `/x/${KEY}` });
        expect(response.statusCode).toBe(200);
      }
      const limited = await app.inject({ method: "GET", url: `/x/${KEY}` });
      expect(limited.statusCode).toBe(429);
      expect(limited.headers["retry-after"]).toBe("1");
      expect(limited.json()).toEqual({
        error: { code: "rate_limited", message: "Too many requests" },
      });
      expectLinkHeaders(limited);
    });
  });
});
