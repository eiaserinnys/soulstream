import { afterEach, describe, expect, it, vi } from "vitest";

import { chromeI18n, readMessages } from "../test/chrome-i18n.js";
import { buildSoulstreamPrompt } from "./shared/prompt.js";
import { PAGE_ACTIONS, type PageActionPayload } from "./shared/schema.js";

const hangul = /[ᄀ-ᇿ㄰-㆏가-힣]/;
const languages = ["ko", "en", "ja", "zh_CN"] as const;

const payload: PageActionPayload = {
  action: "reference_digest",
  url: "https://example.com/post",
  title: "Example Post",
  selectionText: "selected quote",
  metaDescription: "meta summary",
  bodyText: "body text",
  bodyTruncated: false,
  bodyCharLimit: 12_000,
  extractionStatus: "complete",
  source: "content-script",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** Titles that the extension passes to the browser's context menu. */
async function menuTitles(language: string): Promise<string[]> {
  const titles: string[] = [];
  let install: (() => void) | undefined;
  vi.stubGlobal("chrome", {
    i18n: chromeI18n(language),
    runtime: {
      onInstalled: { addListener: (listener: () => void) => { install = listener; } },
      onStartup: { addListener: () => {} },
    },
    contextMenus: {
      onClicked: { addListener: () => {} },
      removeAll: (done: () => void) => done(),
      create: (item: { title: string }) => titles.push(item.title),
    },
  });
  vi.resetModules();
  await import("./background.js");
  install!();
  return titles;
}

describe.each(["en", "ja"])("%s extension copy", (language) => {
  it("registers menu titles without Korean", async () => {
    const titles = await menuTitles(language);
    expect(titles).toHaveLength(PAGE_ACTIONS.length);
    expect(titles.filter((title) => !title || hangul.test(title))).toEqual([]);
  });

  it.each(PAGE_ACTIONS)("builds the %s prompt without Korean", (action) => {
    vi.stubGlobal("chrome", { i18n: chromeI18n(language) });
    const prompts = [
      buildSoulstreamPrompt({ ...payload, action }),
      buildSoulstreamPrompt({ ...payload, action, bodyTruncated: true, selectionText: "" }),
    ];
    expect(prompts.filter((prompt) => hangul.test(prompt))).toEqual([]);
    expect(prompts[1]).toContain("12000");
  });
});

it("keeps the Korean prompt text unchanged", () => {
  vi.stubGlobal("chrome", { i18n: chromeI18n("ko") });
  expect(buildSoulstreamPrompt({ ...payload, bodyTruncated: true })).toBe([
    "Chrome 확장에서 사용자가 우클릭 메뉴로 보낸 페이지입니다.",
    "",
    "작업: 레퍼런스 정리 + 다이제스트 포스트하기",
    "지시: 이 페이지를 레퍼런스로 정리하고 다이제스트 포스트 초안을 작성해줘.",
    "",
    "## 페이지 메타",
    "",
    "- URL: https://example.com/post",
    "- Title: Example Post",
    "- Meta description: meta summary",
    "- Extraction: complete",
    "- Source: content-script",
    "",
    "## 선택 영역\n\nselected quote",
    "",
    "## 본문 후보 (truncated at 12000 chars)\n\nbody text",
    "",
    "## 처리 원칙",
    "",
    "- 제공된 페이지 정보만 근거로 삼아줘.",
    "- 본문 후보가 비어 있거나 잘렸으면 그 한계를 결과에 명시해줘.",
    "- URL은 출처로 보존해줘.",
  ].join("\n"));
});

it.each(PAGE_ACTIONS)("keeps the Korean menu title and instruction for %s", (action) => {
  vi.stubGlobal("chrome", { i18n: chromeI18n("ko") });
  const expected = {
    bookmark: ["북마크하기", "이 페이지를 북마크로 저장해줘. 필요한 태그와 짧은 메모를 함께 남겨줘."],
    bookmark_digest: ["북마크 + 다이제스트 포스트하기", "이 페이지를 북마크로 저장하고 다이제스트 포스트 초안을 작성해줘."],
    reference: ["레퍼런스 정리하기", "이 페이지를 레퍼런스로 정리해줘. 핵심 주장, 출처, 인용 후보, 활용 맥락을 분리해줘."],
    reference_digest: ["레퍼런스 정리 + 다이제스트 포스트하기", "이 페이지를 레퍼런스로 정리하고 다이제스트 포스트 초안을 작성해줘."],
  }[action];
  const prompt = buildSoulstreamPrompt({ ...payload, action });
  expect(prompt).toContain(`작업: ${expected[0]}\n지시: ${expected[1]}\n`);
});

it("has the same message names and placeholders in every language", () => {
  const shape = (language: string) =>
    Object.entries(readMessages(language))
      .map(([name, entry]) => [name, Object.keys(entry.placeholders ?? {}).sort(), [...entry.message.matchAll(/\$[\w@]+\$/g)].map(String).sort()])
      .sort();
  for (const language of languages) expect(shape(language)).toEqual(shape("ko"));
});
