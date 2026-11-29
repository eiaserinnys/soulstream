import { describe, expect, it } from "vitest";

import type { ContextManifestSource } from "../../src/context/compiler/index.js";
import {
  DEFAULT_PAGE_CONTEXT_BUDGETS,
  DefaultPageContextAssembler,
  type PageContextCandidate,
} from "../../src/context/page_context_assembler.js";

function guidance(
  id: string,
  distance: number,
  semanticKey: string,
  text: string,
  positionKey = id,
): PageContextCandidate {
  return {
    category: "guidance",
    semanticKey,
    pageId: "page-1",
    blockId: id,
    positionKey,
    distance,
    text,
    scope: semanticKey.replace("guidance:", ""),
  };
}

describe("DefaultPageContextAssembler", () => {
  it("keeps guidance at 8k and admits one max-sized compiled atom context", () => {
    expect(DEFAULT_PAGE_CONTEXT_BUDGETS).toEqual({
      guidanceChars: 8_000,
      atomRefChars: 52_000,
      sessionDefaultsChars: 0,
      totalChars: 60_000,
    });
  });

  it("keeps the nearest semantic key and renders selected context root-to-leaf", () => {
    const assembler = new DefaultPageContextAssembler();
    const item = assembler.assemble(
      { pageId: "page-1", blockId: "anchor" },
      {
        candidates: [
          guidance("near", 1, "guidance:shared", "near"),
          guidance("root", 4, "guidance:root", "root"),
          guidance("far-duplicate", 5, "guidance:shared", "far"),
        ],
        visitedPages: 2,
        failures: [],
        truncated: false,
      },
    );
    const content = item.content as Record<string, any>;

    expect(content.items.map((entry: any) => entry.block_id)).toEqual(["root", "near"]);
    expect(content.metadata.deduplicated).toBe(1);
  });

  it("orders same-depth blocks by the canonical fractional alphabet", () => {
    const item = new DefaultPageContextAssembler().assemble(
      { pageId: "page-1", blockId: "anchor" },
      {
        candidates: [
          guidance("lowercase", 1, "guidance:lowercase", "lowercase", "a"),
          guidance("uppercase", 1, "guidance:uppercase", "uppercase", "Z"),
        ],
        visitedPages: 1,
        failures: [],
        truncated: false,
      },
    );
    const content = item.content as Record<string, any>;
    expect(content.items.map((entry: any) => entry.block_id)).toEqual([
      "uppercase",
      "lowercase",
    ]);
  });

  it("applies category and total budgets near-first and exposes truncation metadata", () => {
    const assembler = new DefaultPageContextAssembler({
      guidanceChars: 6,
      atomRefChars: 100,
      totalChars: 8,
    });
    const item = assembler.assemble(
      { pageId: "page-1", blockId: "anchor" },
      {
        candidates: [
          guidance("far", 3, "guidance:far", "abcdef"),
          guidance("near", 1, "guidance:near", "12345"),
          {
            category: "atom_ref",
            semanticKey: "atom_ref:atom:n1",
            pageId: "page-1",
            blockId: "atom",
            positionKey: "z",
            distance: 2,
            instance: "atom",
            nodeId: "n1",
            depth: 3,
            titlesOnly: false,
            compiledText: "at",
          },
        ],
        visitedPages: 1,
        failures: [],
        truncated: false,
      },
    );
    const content = item.content as Record<string, any>;

    expect(content.items.find((entry: any) => entry.block_id === "near")).toMatchObject({
      text: "12345",
    });
    expect(content.metadata.truncation.categories.guidance).toMatchObject({
      limit: 6,
      used: 6,
      omitted: 1,
    });
    expect(content.metadata.truncation.total).toMatchObject({
      limit: 8,
      used: 8,
    });
  });

  it("replaces a failed atom source body with its root anchor and keeps the error in the manifest", () => {
    const manifest: ContextManifestSource = {
      id: "page:page-1:atom",
      label: "page atom_ref: n1",
      instance: "atom",
      node_id: "n1",
      mode: "full",
      depth: 3,
      titles_only: false,
      include_ids: true,
      priority: 0,
      never_truncate: false,
      chars: 0,
      token_estimate: 0,
      status: "error",
      truncated: false,
      anchor_count: 0,
    };
    const assembly = new DefaultPageContextAssembler().assembleDetailed(
      { pageId: "page-1", blockId: "anchor" },
      {
        candidates: [{
          category: "atom_ref",
          semanticKey: "atom_ref:atom:n1",
          pageId: "page-1",
          blockId: "atom",
          positionKey: "a",
          distance: 1,
          instance: "atom",
          nodeId: "n1",
          depth: 3,
          titlesOnly: false,
          sourceManifest: manifest,
        }],
        visitedPages: 1,
        failures: [],
        truncated: false,
      },
    );
    const content = assembly.contextItem.content as Record<string, any>;

    expect(content.items).toEqual([
      expect.objectContaining({
        markdown: expect.stringContaining('compile_subtree(node_id="n1")'),
        anchor_count: 1,
      }),
    ]);
    expect(assembly.contextManifest.sources).toEqual([
      expect.objectContaining({ node_id: "n1", status: "error", token_estimate: null }),
    ]);
    expect(assembly.contextManifest.total_token_estimate).toBeNull();
  });

  it("replaces budget-cut atom markdown with a reachable root anchor", () => {
    const item = new DefaultPageContextAssembler({
      guidanceChars: 8,
      atomRefChars: 5,
      totalChars: 5,
    }).assemble(
      { pageId: "page-1", blockId: "anchor" },
      {
        candidates: [{
          category: "atom_ref",
          semanticKey: "atom_ref:atom:n1",
          pageId: "page-1",
          blockId: "atom",
          positionKey: "a",
          distance: 1,
          instance: "atom",
          nodeId: "n1",
          depth: 3,
          titlesOnly: false,
          compiledText: "123456789",
        }],
        visitedPages: 1,
        failures: [],
        truncated: false,
      },
    );
    const content = item.content as Record<string, any>;

    expect(content.items).toEqual([
      expect.objectContaining({
        markdown: expect.stringContaining('compile_subtree(node_id="n1")'),
        truncated: true,
        anchor_count: 1,
      }),
    ]);
    expect(content.items[0].markdown).not.toBe("12345");
    expect(content.metadata.truncation.categories.atom_ref).toMatchObject({
      limit: 5,
      omitted: 1,
    });
    expect(content.metadata.truncation.categories.atom_ref.used)
      .toBe(content.items[0].markdown.length);
  });
});
