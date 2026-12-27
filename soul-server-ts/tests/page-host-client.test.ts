import { afterEach, describe, expect, it, vi } from "vitest";

import { HostPageContextRepository } from "../src/context/page_context_repository.js";
import {
  PageYjsHostClient,
  PageYjsHostClientError,
} from "../src/page/page_host_client.js";

afterEach(() => vi.unstubAllGlobals());

describe("PageYjsHostClient", () => {
  it("uses only the orch host operation endpoint with service bearer headers", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ page: page(), blocks: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const client = makeClient();

    await client.getPage("page-1", false);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://orch.local/api/page-yjs/host/get-page");
    expect(init.headers).toEqual({
      authorization: "Bearer service-token",
      "content-type": "application/json",
    });
    expect(JSON.parse(init.body as string)).toEqual({
      page_id: "page-1",
      include_blocks: false,
    });
  });

  it("sends the current turn delivery IDs through the page context repository", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse([]));
    vi.stubGlobal("fetch", fetchMock);
    const repository = new HostPageContextRepository({} as never, makeClient());
    const links = [{ page_id: "page-1", block_id: "block-1" }];

    await expect(repository.readPageLinks("session-1", links, ["delivery-1"])).resolves.toEqual([]);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://orch.local/api/page-yjs/host/read-context-links");
    expect(JSON.parse(init.body as string)).toEqual({
      context_session_id: "session-1",
      links,
      delivery_ids: ["delivery-1"],
    });
  });

  it("surfaces the orch structured error without a local fallback", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      detail: {
        error: {
          code: "PAGE_NOT_FOUND",
          message: "page not found: missing",
          details: { pageId: "missing" },
        },
      },
    }), { status: 404 })));

    const error = await makeClient().getPage("missing", true)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PageYjsHostClientError);
    expect(error).toMatchObject({
      code: "PAGE_NOT_FOUND",
      status: 404,
      details: { pageId: "missing" },
      message: "page Yjs host get-page failed: page not found: missing",
    });
  });
});

function makeClient() {
  return new PageYjsHostClient({
    orch: {
      baseUrl: "http://orch.local",
      headers: { authorization: "Bearer service-token" },
    },
    logger: { warn: vi.fn() } as never,
  });
}

function jsonResponse(value: unknown) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function page() {
  return {
    id: "page-1",
    title: "Page",
    daily_date: null,
    version: 1,
    archived: false,
    metadata: {},
    created_at: "2026-07-11T00:00:00.000Z",
    updated_at: "2026-07-11T00:00:00.000Z",
  };
}
