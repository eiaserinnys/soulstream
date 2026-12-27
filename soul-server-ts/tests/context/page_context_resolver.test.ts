import { buildUserMessageEvent } from "../../src/task/task_user_message_events.js";
import { formatContextItems } from "../../src/context/prompt_assembler.js";
import { PageYjsHostClientError } from "../../src/page/page_host_client.js";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ATOM_CONTEXT_HEADER,
  type AtomFetchConfig,
} from "../../src/context/atom_context.js";
import { DefaultPageContextAssembler } from "../../src/context/page_context_assembler.js";
import type {
  MountParentResult,
  PageContextAnchor,
  PageContextPage,
  PageContextRepository,
} from "../../src/context/page_context_repository.js";
import { AncestorPageContextResolver } from "../../src/context/page_context_resolver.js";
import type { BlockDto } from "@soulstream/page-model";

const logger = pino({ level: "silent" });
const disabledAtomConfig: AtomFetchConfig = {
  enabled: false,
  serverUrl: "",
  apiKey: "",
};
const enabledAtomConfig: AtomFetchConfig = {
  enabled: true,
  serverUrl: "https://atom.test",
  apiKey: "key",
};

function block(
  id: string,
  parentId: string | null,
  blockType: string,
  text = id,
  properties: Record<string, unknown> = {},
  positionKey = id,
): BlockDto {
  return {
    id,
    page_id: "",
    parent_id: parentId,
    position_key: positionKey,
    block_type: blockType,
    text,
    properties,
    collapsed: false,
  };
}

function page(id: string, blocks: BlockDto[]): PageContextPage {
  return {
    page: {
      id,
      title: id,
      daily_date: null,
      version: 1,
      archived: false,
      metadata: {},
      created_at: "2026-07-13T00:00:00Z",
      updated_at: "2026-07-13T00:00:00Z",
    },
    blocks: blocks.map((entry) => ({ ...entry, page_id: id })),
  };
}

function repository(input: {
  anchor?: PageContextAnchor | null;
  pages?: Record<string, PageContextPage | Error>;
  parents?: Record<string, MountParentResult | Error>;
  anchorError?: Error;
} = {}): PageContextRepository & {
  getAnchor: ReturnType<typeof vi.fn>;
  getPage: ReturnType<typeof vi.fn>;
  listMountParents: ReturnType<typeof vi.fn>;
} {
  return {
    getAnchor: vi.fn(async () => {
      if (input.anchorError) throw input.anchorError;
      return input.anchor === undefined
        ? { pageId: "target", blockId: "anchor" }
        : input.anchor;
    }),
    getPage: vi.fn(async (pageId: string) => {
      const value = input.pages?.[pageId];
      if (value instanceof Error) throw value;
      if (!value) throw new Error(`missing page ${pageId}`);
      return value;
    }),
    listMountParents: vi.fn(async (pageId: string) => {
      const value = input.parents?.[pageId] ?? { items: [], truncated: false };
      if (value instanceof Error) throw value;
      return value;
    }),
  };
}

function resolve(
  repo: PageContextRepository,
  maxPages = 64,
  atomConfig: AtomFetchConfig = disabledAtomConfig,
  options: { guidanceOnly?: boolean; pageIds?: readonly string[]; excludedAtomNodeIds?: readonly string[] } = {},
  contextItems: Array<{ key: string; content: unknown }> = [],
) {
  return new AncestorPageContextResolver(
    repo,
    new DefaultPageContextAssembler(),
    logger,
    maxPages,
  ).resolve({ agentSessionId: "sess-1", contextItems } as never, {} as never, atomConfig, options);
}

function contentOf(result: Awaited<ReturnType<typeof resolve>>): Record<string, any> {
  expect(result.kind).toBe("page-context");
  return (result as any).contextItem.content;
}

describe("AncestorPageContextResolver", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn() as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("resolves server-derived and legacy page ids without a durable anchor", async () => {
    const repo = repository({
      anchor: null,
      pages: {
        root: page("root", [
          block("root-guidance", null, "guidance", "root context", { enabled: true }),
        ]),
        leaf: page("leaf", [
          block("leaf-guidance", null, "guidance", "leaf context", { enabled: true }),
        ]),
      },
    });
    const result = await resolve(
      repo,
      64,
      disabledAtomConfig,
      { pageIds: ["root", "leaf", "root"] },
      [{ key: "page_context_sources", content: {
        pages: [{ page_id: "root" }, { page_id: "leaf" }],
      } }],
    );

    expect(result).toMatchObject({
      kind: "page-context",
      atomNodeIds: [],
      contextItem: { content: { anchor: null } },
    });
    expect(contentOf(result).items.map((item: { text: string }) => item.text)).toEqual([
      "root context",
      "leaf context",
    ]);
    expect(repo.getPage).toHaveBeenCalledTimes(2);
    expect(repo.getPage).toHaveBeenNthCalledWith(1, "root", "sess-1");
    expect(repo.getPage).toHaveBeenNthCalledWith(2, "leaf", "sess-1");
    expect(repo.listMountParents).not.toHaveBeenCalled();
  });

  it("reserves a higher-priority atom node without compiling the page duplicate", async () => {
    const repo = repository({
      anchor: null,
      pages: {
        project: page("project", [
          block("atom", null, "atom_ref", "", {
            instance: "atom",
            nodeId: "shared-node",
            depth: 2,
          }),
        ]),
      },
    });
    const result = await resolve(
      repo,
      64,
      enabledAtomConfig,
      { pageIds: ["project"], excludedAtomNodeIds: ["shared-node"] },
    );

    expect(result).toMatchObject({ kind: "page-context", atomNodeIds: [] });
    expect(contentOf(result).items).toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("renders physical three-depth explicit context root-to-leaf", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ markdown: "# compiled node" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const repo = repository({
      pages: {
        target: page("target", [
          block("root", null, "guidance", "root", { enabled: true, scope: "root" }, "a"),
          block("middle", "root", "atom_ref", "", { instance: "atom", nodeId: "node-1" }, "b"),
          block("leaf", "middle", "guidance", "leaf", { enabled: true, scope: "leaf" }, "c"),
          block("anchor", "leaf", "session_ref", "session", { sessionId: "sess-1", primary: true }, "d"),
        ]),
      },
    });

    const result = await resolve(repo, 64, enabledAtomConfig);
    expect(result).toMatchObject({ atomNodeIds: ["node-1"] });
    const content = contentOf(result);
    expect(content.items.map((entry: any) => entry.block_id)).toEqual([
      "root", "middle", "leaf",
    ]);
    expect(content.items[1]).toMatchObject({
      category: "atom_ref",
      instance: "atom",
      node_id: "node-1",
      depth: 3,
      titles_only: false,
      markdown: expect.stringContaining("# compiled node"),
    });
    expect(content.items[1].markdown).toBe(`${ATOM_CONTEXT_HEADER}# compiled node`);
  });

  it("maps page atom_ref mode through the compiler and reports the page source manifest", async () => {
    const rootNode = "11111111-2222-3333-4444-555555555555";
    const rootCard = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const childNode = "66666666-7777-8888-9999-aaaaaaaaaaaa";
    const childCard = "bbbbbbbb-cccc-dddd-eeee-ffffffffffff";
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const url = new URL(input.toString());
      const depth = url.searchParams.get("depth");
      const markdown = depth === "0"
        ? `# Root <!-- node:${rootNode} card:${rootCard} depth:0 -->\nroot body`
        : `Root <!-- node:${rootNode} card:${rootCard} depth:0 chars:100 -->\n  └── Child <!-- node:${childNode} card:${childCard} depth:1 chars:20 -->`;
      return new Response(JSON.stringify({ markdown }), { status: 200 });
    });
    const repo = repository({
      pages: {
        target: page("target", [
          block("atom", null, "atom_ref", "", {
            instance: "atom",
            nodeId: rootNode,
            depth: 2,
            mode: "index",
          }),
          block("anchor", "atom", "session_ref"),
        ]),
      },
    });

    const result = await resolve(repo, 64, enabledAtomConfig);
    expect(contentOf(result).items[0]).toMatchObject({
      mode: "index",
      markdown: expect.stringContaining("## 드릴다운 색인"),
    });
    expect(result).toMatchObject({
      kind: "page-context",
      contextManifest: {
        source_count: 1,
        sources: [expect.objectContaining({
          id: "page:target:atom",
          node_id: rootNode,
          mode: "index",
          anchor_count: 1,
        })],
      },
    });
  });

  it("resolves explicit project pages root-to-leaf and lets the task page override shared scope", async () => {
    const repo = repository({
      pages: {
        target: page("target", [block("anchor", null, "session_ref")]),
        "project-root": page("project-root", [
          block("root-shared", null, "guidance", "root shared", { enabled: true, scope: "project" }, "a"),
          block("root-only", null, "guidance", "root only", { enabled: true, scope: "root" }, "b"),
        ]),
        "task-page": page("task-page", [
          block("task-shared", null, "guidance", "task shared", { enabled: true, scope: "project" }, "a"),
        ]),
      },
    });
    const task = {
      agentSessionId: "sess-1",
      contextItems: [{
        key: "page_context_sources",
        content: { pages: [{ page_id: "project-root" }, { page_id: "task-page" }] },
      }],
    } as never;
    const resolver = new AncestorPageContextResolver(
      repo,
      new DefaultPageContextAssembler(),
      logger,
    );

    const result = await resolver.resolve(task, {} as never, disabledAtomConfig);
    const content = contentOf(result);

    expect(content.items.map((entry: any) => [entry.block_id, entry.text])).toEqual([
      ["root-only", "root only"],
      ["task-shared", "task shared"],
    ]);
    expect(repo.getPage).toHaveBeenCalledWith("project-root", "sess-1");
    expect(repo.getPage).toHaveBeenCalledWith("task-page", "sess-1");
  });

  it("reads the anchor and sibling pages concurrently and keeps the sequential result order", async () => {
    const guidance = (id: string) => page(id, [
      block(`${id}-mount`, `${id}-guidance`, "session_ref", "", {}, "a"),
      block(`${id}-guidance`, null, "guidance", id, { enabled: true, scope: id }, "a"),
    ]);
    const pages: Record<string, PageContextPage> = {
      first: guidance("first"),
      second: guidance("second"),
      target: page("target", [block("anchor", null, "session_ref")]),
      "parent-a": guidance("parent-a"),
      "parent-b": guidance("parent-b"),
    };
    const delays: Record<string, number> = { first: 20, "parent-a": 20 };
    const started: string[] = [];
    let inFlight: string[] = [];
    const overlaps = new Set<string>();
    const tracked = async <T>(name: string, delayMs: number, value: () => T): Promise<T> => {
      started.push(name);
      for (const other of inFlight) overlaps.add(`${other}+${name}`);
      inFlight.push(name);
      await new Promise((done) => setTimeout(done, delayMs));
      inFlight = inFlight.filter((entry) => entry !== name);
      return value();
    };
    const repo: PageContextRepository = {
      getAnchor: () => tracked("anchor", 5, () => ({ pageId: "target", blockId: "anchor" })),
      getPage: (pageId) => tracked(`page:${pageId}`, delays[pageId] ?? 1, () => pages[pageId]!),
      listMountParents: (pageId) => tracked(`mounts:${pageId}`, 1, () => ({
        truncated: false,
        items: pageId === "target"
          ? [
              { pageId: "parent-b", blockId: "parent-b-mount" },
              { pageId: "parent-a", blockId: "parent-a-mount" },
            ]
          : [],
      })),
    };

    const content = contentOf(await resolve(repo, 64, disabledAtomConfig, {
      pageIds: ["first", "second"],
    }));

    expect(content.items.map((item: { text: string }) => item.text)).toEqual([
      "first",
      "parent-a",
      "parent-b",
      "second",
    ]);
    expect([...overlaps]).toEqual(expect.arrayContaining([
      "anchor+page:first",
      "page:first+page:second",
      "page:target+mounts:target",
      "page:parent-a+page:parent-b",
    ]));
    expect(started.indexOf("page:first")).toBeLessThan(started.indexOf("page:second"));
  });

  it("keeps the nearest explicit sources when the bounded traversal budget is exhausted", async () => {
    const repo = repository({
      pages: {
        target: page("target", [block("anchor", null, "session_ref")]),
        root: page("root", [block("root", null, "guidance", "root", { enabled: true, scope: "root" })]),
        child: page("child", [block("child", null, "guidance", "child", { enabled: true, scope: "child" })]),
        task: page("task", [block("task", null, "guidance", "task", { enabled: true, scope: "task" })]),
      },
    });
    const task = {
      agentSessionId: "sess-1",
      contextItems: [{
        key: "page_context_sources",
        content: { pages: [{ page_id: "root" }, { page_id: "child" }, { page_id: "task" }] },
      }],
    } as never;
    const resolver = new AncestorPageContextResolver(
      repo,
      new DefaultPageContextAssembler(),
      logger,
      3,
    );

    const content = contentOf(await resolver.resolve(task, {} as never, disabledAtomConfig));

    expect(content.items.map((entry: any) => entry.block_id)).toEqual(["child", "task"]);
    expect(repo.getPage).not.toHaveBeenCalledWith("root", "sess-1");
  });

  it("parses atom_ref depth and titlesOnly, clamps depth, and compiles selected refs", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const limit = new URL(input.toString()).searchParams.get("limit") ?? "all";
      return new Response(JSON.stringify({ markdown: `compiled-${limit}` }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const repo = repository({
      pages: {
        target: page("target", [
          block("max", null, "atom_ref", "", {
            instance: "atom",
            nodeId: "node-max",
            depth: 99,
            titlesOnly: true,
            limit: 3,
          }),
          block("default", "max", "atom_ref", "", {
            instance: "atom",
            nodeId: "node-default",
            depth: "not-a-number",
            titlesOnly: "true",
            limit: "3",
          }),
          block("min", "default", "atom_ref", "", {
            instance: "atom",
            nodeId: "node-min",
            depth: -4,
            limit: 0,
          }),
          block("anchor", "min", "session_ref"),
        ]),
      },
    });

    const content = contentOf(await resolve(repo, 64, enabledAtomConfig));
    expect(content.items.map((entry: any) => ({
      nodeId: entry.node_id,
      depth: entry.depth,
      titlesOnly: entry.titles_only,
      limit: entry.limit ?? null,
      markdown: entry.markdown,
    }))).toEqual([
      { nodeId: "node-max", depth: 5, titlesOnly: true, limit: 3, markdown: expect.stringContaining("compiled-3") },
      { nodeId: "node-default", depth: 3, titlesOnly: false, limit: null, markdown: expect.stringContaining("compiled-all") },
      { nodeId: "node-min", depth: 1, titlesOnly: false, limit: null, markdown: expect.stringContaining("compiled-all") },
    ]);
    const urls = vi.mocked(globalThis.fetch).mock.calls.map(
      (call) => new URL(call[0].toString()),
    );
    expect(urls.map((url) => url.searchParams.get("depth"))).toEqual(["1", "3", "5"]);
    expect(urls.map((url) => url.searchParams.has("titles_only"))).toEqual([
      false,
      false,
      true,
    ]);
    expect(urls.map((url) => url.searchParams.get("limit"))).toEqual([null, null, "3"]);
  });

  it("compiles only the nearest duplicate atom_ref and preserves its depth", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ markdown: "nearest" }), { status: 200 }),
    );
    const repo = repository({
      pages: {
        target: page("target", [
          block("far", null, "atom_ref", "", {
            instance: "atom",
            nodeId: "same-node",
            depth: 5,
          }),
          block("near", "far", "atom_ref", "", {
            instance: "atom",
            nodeId: "same-node",
            depth: 2,
          }),
          block("anchor", "near", "session_ref"),
        ]),
      },
    });

    const result = await resolve(repo, 64, enabledAtomConfig);
    expect(result).toMatchObject({ atomNodeIds: ["same-node"] });
    const content = contentOf(result);
    expect(globalThis.fetch).toHaveBeenCalledOnce();
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining("depth=2"),
      expect.any(Object),
    );
    expect(content.items).toEqual([
      expect.objectContaining({ block_id: "near", depth: 2, markdown: expect.stringContaining("nearest") }),
    ]);
    expect(content.metadata.deduplicated).toBe(1);
  });

  it("keeps a failed atom compile as its root anchor while retaining other page context", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response("unavailable", { status: 503 }),
    );
    const repo = repository({
      pages: {
        target: page("target", [
          block("guidance", null, "guidance", "kept", {
            enabled: true,
            scope: "kept",
          }),
          block("atom", "guidance", "atom_ref", "", {
            instance: "atom",
            nodeId: "node-down",
          }),
          block("anchor", "atom", "session_ref"),
        ]),
      },
    });

    const content = contentOf(await resolve(repo, 64, enabledAtomConfig));
    expect(content.items).toEqual([
      expect.objectContaining({ block_id: "guidance", text: "kept" }),
      expect.objectContaining({
        block_id: "atom",
        node_id: "node-down",
        markdown: expect.stringContaining('compile_subtree(node_id="node-down")'),
        anchor_count: 1,
      }),
    ]);
    expect(content.metadata.truncation.categories.atom_ref).toMatchObject({
      used: expect.any(Number),
      omitted: 0,
    });
  });

  it("traverses two reverse mount parents in stable order", async () => {
    const repo = repository({
      pages: {
        target: page("target", [block("anchor", null, "session_ref")]),
        "parent-a": page("parent-a", [
          block("guidance-a", null, "guidance", "A", { enabled: true, scope: "a" }, "a"),
          block("mount-a", "guidance-a", "paragraph", "[[target]]", {}, "b"),
        ]),
        "parent-b": page("parent-b", [
          block("guidance-b", null, "guidance", "B", { enabled: true, scope: "b" }, "b"),
          block("mount-b", "guidance-b", "paragraph", "[[target]]", {}, "c"),
        ]),
      },
      parents: {
        target: {
          items: [
            { pageId: "parent-b", blockId: "mount-b" },
            { pageId: "parent-a", blockId: "mount-a" },
          ],
          truncated: false,
        },
      },
    });

    const content = contentOf(await resolve(repo));
    expect(content.items.map((entry: any) => entry.block_id)).toEqual([
      "guidance-a", "guidance-b",
    ]);
  });

  it("chooses the canonical fractional mount path when one page mounts the target twice", async () => {
    const repo = repository({
      pages: {
        target: page("target", [block("anchor", null, "session_ref")]),
        parent: page("parent", [
          block("guidance-by-id", null, "guidance", "wrong", {
            enabled: true,
            scope: "by-id",
          }, "A"),
          block("aaa-mount", "guidance-by-id", "paragraph", "[[target]]", {}, "a"),
          block("guidance-by-position", null, "guidance", "right", {
            enabled: true,
            scope: "by-position",
          }, "B"),
          block("zzz-mount", "guidance-by-position", "paragraph", "[[target]]", {}, "Z"),
        ]),
      },
      parents: {
        target: {
          items: [
            { pageId: "parent", blockId: "zzz-mount" },
            { pageId: "parent", blockId: "aaa-mount" },
          ],
          truncated: false,
        },
      },
    });

    const content = contentOf(await resolve(repo));
    expect(content.items).toEqual([
      expect.objectContaining({ block_id: "guidance-by-position", text: "right" }),
    ]);
    expect(repo.getPage).toHaveBeenCalledTimes(2);
  });

  it("deduplicates a diamond and terminates a mount cycle by page id", async () => {
    const repo = repository({
      pages: {
        target: page("target", [block("anchor", null, "session_ref")]),
        left: page("left", [block("mount-left", null, "paragraph")]),
        right: page("right", [block("mount-right", null, "paragraph")]),
        root: page("root", [
          block("root-guidance", null, "guidance", "root", { enabled: true, scope: "root" }),
          block("mount-root", "root-guidance", "paragraph"),
        ]),
      },
      parents: {
        target: { items: [
          { pageId: "left", blockId: "mount-left" },
          { pageId: "right", blockId: "mount-right" },
        ], truncated: false },
        left: { items: [{ pageId: "root", blockId: "mount-root" }], truncated: false },
        right: { items: [{ pageId: "root", blockId: "mount-root" }], truncated: false },
        root: { items: [{ pageId: "target", blockId: "anchor" }], truncated: false },
      },
    });

    const content = contentOf(await resolve(repo));
    expect(content.items.map((entry: any) => entry.block_id)).toEqual(["root-guidance"]);
    expect(repo.getPage).toHaveBeenCalledTimes(4);
    expect(content.metadata.traversal.visited_pages).toBe(4);
  });

  it("lets the nearer ancestor win the same semantic key", async () => {
    const repo = repository({
      pages: {
        target: page("target", [
          block("far", null, "guidance", "far", { enabled: true, scope: "shared" }),
          block("near", "far", "guidance", "near", { enabled: true, scope: "shared" }),
          block("anchor", "near", "session_ref"),
        ]),
      },
    });
    const content = contentOf(await resolve(repo));
    expect(content.items).toHaveLength(1);
    expect(content.items[0]).toMatchObject({ block_id: "near", text: "near" });
  });

  it("resolves session defaults near-first without rendering them into the prompt", async () => {
    const repo = repository({
      pages: {
        target: page("target", [
          block("defaults-far", null, "session_defaults", "", {
            scope: "run",
            agentId: "agent-far",
          }),
          block("defaults-near", "defaults-far", "session_defaults", "", {
            scope: "run",
            agentId: "agent-near",
            nodeId: "node-near",
          }),
          block("guidance", "defaults-near", "guidance", "visible", {
            enabled: true,
            scope: "visible",
          }),
          block("anchor", "guidance", "session_ref"),
        ]),
      },
    });

    const content = contentOf(await resolve(repo));
    expect(content.items.map((entry: any) => entry.block_id)).toEqual(["guidance"]);
    expect(content.metadata.deduplicated).toBe(1);
    expect(content.metadata.truncation.categories.session_defaults).toEqual({
      limit: 0,
      used: 0,
      omitted: 1,
    });
  });

  it("excludes prose, session_ref, checklist, and disabled guidance", async () => {
    const repo = repository({
      pages: {
        target: page("target", [
          block("guidance", null, "guidance", "kept", { enabled: true, scope: "kept" }),
          block("prose", "guidance", "paragraph", "not context"),
          block("check", "prose", "checklist", "not context", { checked: false }),
          block("disabled", "check", "guidance", "not context", { enabled: false, scope: "off" }),
          block("session", "disabled", "session_ref", "not context"),
          block("anchor", "session", "session_ref"),
        ]),
      },
    });
    const content = contentOf(await resolve(repo));
    expect(content.items.map((entry: any) => entry.block_id)).toEqual(["guidance"]);
  });

  it("falls back to legacy context when binding lookup fails", async () => {
    const repo = repository({ anchorError: new Error("db unavailable") });
    await expect(resolve(repo)).resolves.toEqual({ kind: "no-page-anchor" });
  });

  it("isolates one missing parent branch while keeping anchored context", async () => {
    const repo = repository({
      pages: {
        target: page("target", [
          block("target-guidance", null, "guidance", "target", { enabled: true, scope: "target" }),
          block("anchor", "target-guidance", "session_ref"),
        ]),
        good: page("good", [
          block("good-guidance", null, "guidance", "good", { enabled: true, scope: "good" }),
          block("good-mount", "good-guidance", "paragraph"),
        ]),
        missing: new Error("page host 404 forbidden"),
      },
      parents: {
        target: { items: [
          { pageId: "good", blockId: "good-mount" },
          { pageId: "missing", blockId: "missing-mount" },
        ], truncated: false },
      },
    });
    const content = contentOf(await resolve(repo));
    expect(content.items.map((entry: any) => entry.block_id)).toEqual([
      "good-guidance", "target-guidance",
    ]);
    expect(content.metadata.traversal.failures).toEqual([
      expect.objectContaining({ stage: "page", page_id: "missing" }),
    ]);
  });

  it("records a missing entry block and still traverses that page's reverse mount parents", async () => {
    const repo = repository({
      pages: {
        target: page("target", [block("anchor", null, "session_ref")]),
        parent: page("parent", [block("unrelated", null, "paragraph")]),
        root: page("root", [
          block("root-guidance", null, "guidance", "root", {
            enabled: true,
            scope: "root",
          }, "A"),
          block("root-mount", "root-guidance", "paragraph", "[[parent]]", {}, "B"),
        ]),
      },
      parents: {
        target: {
          items: [{ pageId: "parent", blockId: "deleted-mount" }],
          truncated: false,
        },
        parent: {
          items: [{ pageId: "root", blockId: "root-mount" }],
          truncated: false,
        },
      },
    });

    const content = contentOf(await resolve(repo));
    expect(content.items).toEqual([
      expect.objectContaining({ block_id: "root-guidance", text: "root" }),
    ]);
    expect(content.metadata.traversal.failures).toEqual([
      expect.objectContaining({
        stage: "block",
        page_id: "parent",
        block_id: "deleted-mount",
      }),
    ]);
  });

  it("keeps target context when reverse mount lookup fails", async () => {
    const repo = repository({
      pages: {
        target: page("target", [
          block("guidance", null, "guidance", "kept", { enabled: true, scope: "kept" }),
          block("anchor", "guidance", "session_ref"),
        ]),
      },
      parents: { target: new Error("backlink host unavailable") },
    });
    const content = contentOf(await resolve(repo));
    expect(content.items).toEqual([
      expect.objectContaining({ block_id: "guidance", text: "kept" }),
    ]);
    expect(content.metadata.traversal.failures).toEqual([
      expect.objectContaining({ stage: "mounts", page_id: "target" }),
    ]);
  });

  it("preserves the durable anchor and isolates a target page read failure", async () => {
    const content = contentOf(await resolve(repository({
      pages: { target: new Error("owner page host unavailable") },
    })));
    expect(content.anchor).toEqual({ page_id: "target", block_id: "anchor" });
    expect(content.items).toEqual([]);
    expect(content.metadata.traversal.failures).toEqual([
      expect.objectContaining({ stage: "page", page_id: "target" }),
    ]);
  });

  it("caps traversal pages and marks metadata without throwing", async () => {
    const repo = repository({
      pages: {
        target: page("target", [block("anchor", null, "session_ref")]),
        parent: page("parent", [block("mount", null, "paragraph")]),
      },
      parents: {
        target: { items: [{ pageId: "parent", blockId: "mount" }], truncated: false },
      },
    });
    const content = contentOf(await resolve(repo, 1));
    expect(content.metadata.traversal).toMatchObject({
      visited_pages: 1,
      truncated: true,
    });
  });
});

it("keeps only guidance from readable ancestors without compiling or counting page refs", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected Atom request"));
  try {
    const repo = repository({
      pages: {
        target: page("target", [block("anchor", "ref", "text"),
          block("ref", null, "atom_ref", "hidden title", { instance: "atom", nodeId: "secret-node" })]),
        allowed: page("allowed", [block("mount", "guide", "text"),
          block("guide", null, "guidance", "parent instructions", { enabled: true })]),
        denied: new Error("private error"),
      },
      parents: { target: { items: [
        { pageId: "allowed", blockId: "mount" }, { pageId: "denied", blockId: "private-block" },
      ], truncated: false } },
    });
    const result = await resolve(repo, 64, enabledAtomConfig, { guidanceOnly: true, pageIds: ["missing"] });
    expect(contentOf(result)).toMatchObject({ anchor: null, metadata: {
      deduplicated: 0, traversal: { visited_pages: 1, failures: [] },
    } });
    expect(JSON.stringify(result)).toContain("parent instructions");
    expect(JSON.stringify(result)).not.toMatch(/secret-node|hidden title|private|denied|missing|target/);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

it("omits refused anchors and skips context with an older orchestrator", async () => {
  for (const error of [new Error("denied"),
    new PageYjsHostClientError("PAGE_YJS_HOST_OPERATION_NOT_FOUND", 404, "old", {})]) {
    const repo = repository({ pages: { target: error } });
    expect(await resolve(repo, 64, disabledAtomConfig, { guidanceOnly: true }))
      .toEqual({ kind: "no-page-anchor" });
  }
});

it("keeps concurrent personal builds out of inFlightCompiles and redacts first and rebuilt history", async () => {
  const project = (id: string) => page(id, [
    block("ref", null, "atom_ref", "", { instance: "atom", nodeId: "same", depth: 2, mode: "full" }),
    block("guide", null, "guidance", "instructions", { enabled: true }),
    block("skip", null, "atom_ref", "", { instance: "atom", nodeId: "session-source" }),
  ]);
  const repo = repository({ anchor: null, pages: { far: project("far"), near: project("near") } });
  const options = { pageIds: ["far", "near"], excludedAtomNodeIds: ["session-source"] };
  const resolver = new AncestorPageContextResolver(repo, new DefaultPageContextAssembler(), logger);
  const build = async (session: string, guidanceOnly = true) => {
    const result = await resolver.resolve({ agentSessionId: session, contextItems: [] } as never,
      {} as never, enabledAtomConfig, { ...options, guidanceOnly });
    if (result.kind !== "page-context") throw Error("missing guidance");
    return result.contextItem;
  };
  let revoked = false;
  const personal = vi.fn(async (session: string, links: {page_id:string;block_id:string}[]) =>
    revoked ? [] : links.map(link => ({ ...link, node_id: "same", root: "private-" + session, mode: "full" as const })));
  repo.readPageLinks = personal;
  const shared = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({ markdown: "# shared-only" }));
  try {
    const [alice, bob, admin] = await Promise.all([build("alice"), build("bob"), build("admin", false)]);
    expect(shared).toHaveBeenCalledTimes(1);
    expect(String(shared.mock.calls[0]![0])).toContain("/api/tree/same/compile?depth=3");
    expect(formatContextItems([admin])).toContain("shared-only");
    expect(formatContextItems([admin])).not.toContain("private-");
    expect(formatContextItems([bob])).toContain("private-bob");
    expect(formatContextItems([bob])).not.toContain("private-alice");
    for (const item of [alice, await build("alice")]) {
      const event = buildUserMessageEvent({ text: "request", contextItems: [item] });
      expect(JSON.stringify(event)).toContain("Personal Atom content omitted.");
      expect(JSON.stringify(event)).toContain('"node_id":"same"');
      expect(JSON.stringify(event)).not.toContain("private-");
      const prompt = formatContextItems([item]);
      expect(prompt).toContain("private-alice");
      expect(prompt).not.toMatch(/shared-only|private-bob/);
    }
    expect(JSON.stringify(buildUserMessageEvent({ text: "request", contextItems: [admin] }))).toContain("shared-only");
    revoked = true;
    expect(JSON.stringify(await build("alice"))).not.toMatch(/private-|same/);
    expect(personal).toHaveBeenCalledTimes(4);
    for (const [, links] of personal.mock.calls) expect(links).toEqual([{ page_id: "near", block_id: "ref" }]);
    expect(shared).toHaveBeenCalledTimes(1);
    for (const failure of [new PageYjsHostClientError("PAGE_YJS_HOST_OPERATION_NOT_FOUND", 404, "old", {}),
      Error("timeout"), Error("unavailable")]) {
      personal.mockRejectedValueOnce(failure);
      const guidance = JSON.stringify(await build("alice"));
      expect(guidance).toContain("instructions");
      expect(guidance).not.toMatch(/same|private-|timeout|unavailable|old|atom_ref:/);
    }
  } finally {
    shared.mockRestore();
  }
});
