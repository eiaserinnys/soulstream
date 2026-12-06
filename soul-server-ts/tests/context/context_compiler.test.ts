import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CONTEXT_COMPILER_VERSION,
  compileContexts,
  mergeContextManifests,
  type ContextFilterParameters,
} from "../../src/context/compiler/index.js";
import {
  ATOM_CONTEXT_HEADER,
  formatAtomContext,
  type AtomContextSpec,
  type AtomFetchConfig,
} from "../../src/context/atom_context.js";

const silentLogger = pino({ level: "silent" });
const config: AtomFetchConfig = {
  defaultId: "inst-a",
  enabled: true,
  serverUrl: "https://atom.test",
  apiKey: "key",
};

describe("context compiler golden parity", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn(async (input) => {
      const url = new URL(input.toString());
      return new Response(JSON.stringify({ markdown: `compiled:${url.search}` }), {
        status: 200,
      });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("records 27,323 Korean UTF-16 units without deriving tokens for the source or total", async () => {
    const markdown = "규".repeat(27_323);
    globalThis.fetch = vi.fn(async () => Response.json({ markdown }));
    const compiled = await compileContexts(config, [{ nodeId: "rules", depth: 5, titlesOnly: false }], silentLogger);

    expect(compiled.assembled).toBe(formatAtomContext(markdown));
    expect(compiled.manifest).toMatchObject({
      total_chars: compiled.assembled?.length,
      total_token_estimate: null,
      sources: [expect.objectContaining({ chars: 27_323, token_estimate: null })],
    });
  });

  const cases: Array<{ name: string; spec: AtomContextSpec; expectedQuery: string; expectedMarkdown: string }> = [
    {
      name: "depth full",
      spec: { nodeId: "node-full", depth: 5, titlesOnly: false },
      expectedQuery: "depth=5",
      expectedMarkdown: "compiled:?depth=5&max_chars=50000&include_ids=true",
    },
    {
      name: "titles_only",
      spec: { nodeId: "node-titles", depth: 2, titlesOnly: true },
      expectedQuery: "titles_only=true",
      expectedMarkdown: "compiled:?depth=2&max_chars=50000&include_ids=true&titles_only=true",
    },
    {
      name: "include_ids false",
      spec: { nodeId: "node-no-ids", depth: 3, titlesOnly: false, includeIds: false },
      expectedQuery: "include_ids=false",
      expectedMarkdown: "compiled:?depth=3&max_chars=50000&include_ids=false",
    },
    {
      name: "limit",
      spec: { nodeId: "node-limited", depth: 1, titlesOnly: false, limit: 7 },
      expectedQuery: "limit=7",
      expectedMarkdown: "compiled:?depth=1&max_chars=50000&include_ids=true&limit=7",
    },
  ];

  for (const golden of cases) {
    it(`keeps the assembled bytes for ${golden.name}`, async () => {
      const compiled = await compileContexts(config, [golden.spec], silentLogger);

      expect(compiled.assembled).toBe(formatAtomContext(golden.expectedMarkdown));
      expect(compiled.materialParts?.reduce(
        (sum, part) => sum + (part.raw_chars_utf16 ?? 0),
        0,
      )).toBe(compiled.assembled?.length);
      expect(compiled.materialParts).toContainEqual(expect.objectContaining({
        category: "soulstream_injection",
        source_key: `source/inst-a/${golden.spec.nodeId}/0`,
        approximate_tokens: null,
        estimate_source: null,
      }));
      expect(compiled.sections).toHaveLength(1);
      expect(compiled.sections[0]?.source).toMatchObject({
        id: golden.spec.nodeId,
        instance: "inst-a",
        ...golden.spec,
        priority: 0,
        neverTruncate: false,
      });
      expect(compiled.manifest).toMatchObject({
        compiler_version: CONTEXT_COMPILER_VERSION,
        source_count: 1,
        sources: [expect.objectContaining({
          node_id: golden.spec.nodeId,
          depth: golden.spec.depth,
          titles_only: golden.spec.titlesOnly,
          status: "ok",
        })],
      });
      expect(compiled.manifest.spec_hash).toMatch(/^[0-9a-f]{64}$/);
      const compilerUrl = vi.mocked(globalThis.fetch).mock.calls[0]?.[0]?.toString() ?? "";
      expect(compilerUrl).toContain(golden.expectedQuery);
    });
  }

  it("preserves multi-source assembly and partial-failure fallback", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const url = new URL(input.toString());
      if (url.pathname.includes("node-error")) {
        return new Response("unavailable", { status: 503 });
      }
      return new Response(JSON.stringify({ markdown: "# surviving source" }), { status: 200 });
    });
    const specs: AtomContextSpec[] = [
      { nodeId: "node-error", depth: 1, titlesOnly: false },
      { nodeId: "node-ok", depth: 2, titlesOnly: true, includeIds: false },
    ];

    const compiled = await compileContexts(config, specs, silentLogger);

    expect(compiled.assembled).toBe([
      `${ATOM_CONTEXT_HEADER}`,
      "## atom node: node-ok",
      "depth=2, titles_only=true",
      "",
      "# surviving source",
    ].join("\n"));
    expect(compiled.materialParts?.reduce(
      (sum, part) => sum + (part.raw_chars_utf16 ?? 0),
      0,
    )).toBe(compiled.assembled?.length);
    expect(compiled.materialParts).toContainEqual(expect.objectContaining({
      source_key: "source/inst-a/node-ok/1",
      category: "soulstream_injection",
    }));
    expect(compiled.sections).toHaveLength(2);
    expect(compiled.sections[0]?.markdown).toBeNull();
    expect(compiled.sections[1]?.markdown).toBe("# surviving source");
  });

  it("requests all sources together and keeps array order when they finish out of order", async () => {
    const delays: Record<string, number> = { "node-a": 40, "node-b": 20, "node-c": 0 };
    const started: string[] = [];
    const finished: string[] = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const nodeId = new URL(input.toString()).pathname.split("/")[3]!;
      started.push(nodeId);
      await new Promise((resolve) => setTimeout(resolve, delays[nodeId]));
      finished.push(nodeId);
      return new Response(JSON.stringify({ markdown: `# ${nodeId}` }), { status: 200 });
    });
    const specs: AtomContextSpec[] = [
      { nodeId: "node-a", depth: 1, titlesOnly: false },
      { nodeId: "node-b", depth: 1, titlesOnly: false },
      { nodeId: "node-c", depth: 1, titlesOnly: false },
    ];

    const compiled = await compileContexts(config, specs, silentLogger);

    expect(started).toEqual(["node-a", "node-b", "node-c"]);
    expect(finished).toEqual(["node-c", "node-b", "node-a"]);
    expect(compiled.sections.map((section) => section.markdown)).toEqual([
      "# node-a",
      "# node-b",
      "# node-c",
    ]);
    expect(compiled.assembled?.indexOf("# node-a")).toBeLessThan(compiled.assembled!.indexOf("# node-b"));
    expect(compiled.assembled?.indexOf("# node-b")).toBeLessThan(compiled.assembled!.indexOf("# node-c"));
  });

  it("records ok, empty, and error observations without changing fallback output", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const url = new URL(input.toString());
      if (url.pathname.includes("node-error")) {
        return new Response("unavailable", { status: 503 });
      }
      if (url.pathname.includes("node-empty")) {
        return new Response(JSON.stringify({ markdown: "" }), { status: 200 });
      }
      return new Response(JSON.stringify({ markdown: "# 안녕" }), { status: 200 });
    });
    const specs: AtomContextSpec[] = [
      { nodeId: "node-ok", depth: 5, titlesOnly: false, includeIds: false, limit: 9 },
      { nodeId: "node-empty", depth: 2, titlesOnly: true },
      { nodeId: "node-error", depth: 1, titlesOnly: false },
    ];

    const compiled = await compileContexts(config, specs, silentLogger);

    expect(compiled.manifest).toMatchObject({
      compiler_version: CONTEXT_COMPILER_VERSION,
      source_count: 3,
      total_chars: compiled.assembled?.length,
      total_token_estimate: null,
      sources: [
        {
          id: "node-ok",
          label: "atom node: node-ok",
          instance: "inst-a",
          node_id: "node-ok",
          mode: "full",
          depth: 5,
          titles_only: false,
          include_ids: false,
          limit: 9,
          priority: 0,
          never_truncate: false,
          chars: 4,
          token_estimate: null,
          status: "ok",
          truncated: false,
          anchor_count: 0,
        },
        expect.objectContaining({ node_id: "node-empty", mode: "titles", status: "empty", chars: 0 }),
        expect.objectContaining({ node_id: "node-error", status: "error", chars: 0 }),
      ],
    });
  });

  it("hashes the desired spec deterministically and changes when the spec changes", async () => {
    const base = await compileContexts(
      config,
      [{ nodeId: "node-a", depth: 2, titlesOnly: false }],
      silentLogger,
    );
    const repeated = await compileContexts(
      config,
      [{ nodeId: "node-a", depth: 2, titlesOnly: false }],
      silentLogger,
    );
    const changed = await compileContexts(
      config,
      [{ nodeId: "node-a", depth: 3, titlesOnly: false }],
      silentLogger,
    );

    expect(repeated.manifest.spec_hash).toBe(base.manifest.spec_hash);
    expect(changed.manifest.spec_hash).not.toBe(base.manifest.spec_hash);
  });

  it("merges source manifests and attaches existing page truncation accounting", async () => {
    const first = await compileContexts(
      config,
      [{ nodeId: "agent", depth: 5, titlesOnly: false }],
      silentLogger,
    );
    const second = await compileContexts(
      config,
      [{ nodeId: "folder", depth: 2, titlesOnly: true }],
      silentLogger,
    );
    const pageTruncation = {
      categories: {
        guidance: { limit: 8_000, used: 120, omitted: 0 },
        atom_ref: { limit: 52_000, used: 300, omitted: 1 },
        session_defaults: { limit: 0, used: 0, omitted: 2 },
      },
      total: { limit: 60_000, used: 420, omitted: 1 },
    };

    const merged = mergeContextManifests(
      [first.manifest, second.manifest],
      pageTruncation,
    );

    expect(merged).toMatchObject({
      compiler_version: CONTEXT_COMPILER_VERSION,
      source_count: 2,
      total_token_estimate: null,
      sources: [
        expect.objectContaining({ node_id: "agent" }),
        expect.objectContaining({ node_id: "folder" }),
      ],
      page_context: { truncation: pageTruncation },
    });
    expect(merged.total_chars).toBe(first.manifest.total_chars + second.manifest.total_chars);
  });
});

describe("context compiler applies_when filter", () => {
  const originalFetch = globalThis.fetch;
  const logger = { warn: vi.fn() };
  const session: ContextFilterParameters = {
    source: "agent",
    node_id: "node-m",
    folder_id: "folder-a",
    agent: "agent-s",
  };

  beforeEach(() => {
    logger.warn.mockClear();
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ markdown: "# included" }), { status: 200 })) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it.each([
    ["omitted condition", undefined],
    ["field-local OR", { source: ["browser", "agent"] }],
    ["cross-field AND", {
      source: ["agent"],
      node_id: ["node-m"],
      folder_id: ["folder-a"],
      agent: ["agent-s"],
    }],
  ])("injects a source for %s", async (_name, appliesWhen) => {
    const compiled = await compileContexts(config, [{
      nodeId: "node-included",
      depth: 1,
      titlesOnly: false,
      ...(appliesWhen ? { appliesWhen } : {}),
    }], logger, session);

    expect(compiled.assembled).toContain("# included");
    expect(compiled.manifest.sources[0]).toMatchObject({ status: "ok" });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["OR miss", { source: ["browser", "slack"] }],
    ["AND miss", { source: ["agent"], agent: ["agent-q"] }],
    ["missing session parameter", { source: ["agent"], folder_id: ["folder-a"] }, {
      source: "agent",
      node_id: "node-m",
      agent: "agent-s",
    }],
    ["empty OR set", { source: [] }],
  ])("records a filtered observation for %s", async (_name, appliesWhen, parameters: ContextFilterParameters = session) => {
    const compiled = await compileContexts(config, [{
      nodeId: "node-filtered",
      depth: 1,
      titlesOnly: false,
      appliesWhen,
    }], logger, parameters);

    expect(compiled.assembled).toBeNull();
    expect(compiled.sections).toHaveLength(1);
    expect(compiled.manifest).toMatchObject({
      source_count: 1,
      total_chars: 0,
      total_token_estimate: null,
      sources: [{
        node_id: "node-filtered",
        applies_when: appliesWhen,
        status: "filtered",
        chars: 0,
        token_estimate: null,
        truncated: false,
        anchor_count: 0,
      }],
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("matches the host OS condition and filters a different OS", async () => {
    const appliesWhen = { os: ["windows"] };
    const included = await compileContexts(config, [{
      nodeId: "node-windows",
      depth: 1,
      titlesOnly: false,
      appliesWhen,
    }], logger, { ...session, os: "windows" });
    const filtered = await compileContexts(config, [{
      nodeId: "node-linux",
      depth: 1,
      titlesOnly: false,
      appliesWhen,
    }], logger, { ...session, os: "linux" });

    expect(included.manifest.sources[0]?.status).toBe("ok");
    expect(filtered.manifest.sources[0]?.status).toBe("filtered");
    expect(globalThis.fetch).toHaveBeenCalledOnce();
  });

  it("warns and ignores an unknown host OS condition value", async () => {
    const appliesWhen = { os: ["win32"] };
    const compiled = await compileContexts(config, [{
      nodeId: "node-unknown-os",
      depth: 1,
      titlesOnly: false,
      appliesWhen,
    }], logger, { ...session, os: "windows" });

    expect(compiled.manifest.sources[0]).toMatchObject({ status: "ok", applies_when: appliesWhen });
    expect(globalThis.fetch).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ field: "os", value: "win32", nodeId: "node-unknown-os" }),
      "[context compiler] unknown applies_when value — ignoring condition",
    );
  });

  it("warns and ignores unknown fields and values instead of silently filtering", async () => {
    const appliesWhen = {
      future_field: ["future-value"],
      source: ["future-source"],
      folder_id: [42],
      agent: [42],
    };
    const compiled = await compileContexts(config, [{
      nodeId: "node-forward-compatible",
      depth: 1,
      titlesOnly: false,
      appliesWhen,
    }], logger, session);

    expect(compiled.manifest.sources[0]).toMatchObject({ status: "ok", applies_when: appliesWhen });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ field: "future_field", nodeId: "node-forward-compatible" }),
      "[context compiler] unknown applies_when field — ignoring condition",
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ field: "source", value: "future-source" }),
      "[context compiler] unknown applies_when value — ignoring condition",
    );
  });

  it("accepts the active trello_watcher source in context filters", async () => {
    const compiled = await compileContexts(config, [{
      nodeId: "node-active-source",
      depth: 1,
      titlesOnly: false,
      appliesWhen: { source: ["trello_watcher"] },
    }], logger, { ...session, source: "trello_watcher" });

    expect(compiled.manifest.sources[0]?.status).toBe("ok");
    expect(compiled.manifest.sources[0]?.applies_when).toEqual({ source: ["trello_watcher"] });
    expect(globalThis.fetch).toHaveBeenCalledOnce();
    expect(logger.warn).not.toHaveBeenCalledWith(
      expect.objectContaining({ field: "source", value: "trello_watcher" }),
      "[context compiler] unknown applies_when value — ignoring condition",
    );
  });

  it("ignores the whole condition when an OR array contains an unknown value", async () => {
    const compiled = await compileContexts(config, [{
      nodeId: "node-mixed",
      depth: 1,
      titlesOnly: false,
      appliesWhen: { source: ["future-source", "browser"] },
    }], logger, session);

    expect(compiled.manifest.sources[0]?.status).toBe("ok");
    expect(globalThis.fetch).toHaveBeenCalledOnce();
  });
});
