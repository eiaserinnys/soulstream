/** @vitest-environment happy-dom */
import { createElement, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const parses = vi.hoisted(() => vi.fn());
vi.mock("react-markdown", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-markdown")>();
  return {
    ...actual,
    default: (props: ComponentProps<typeof actual.default>) => {
      parses(props.children);
      return actual.default(props);
    },
  };
});

import { MarkdownContent } from "./MarkdownContent";

type Props = ComponentProps<typeof MarkdownContent>;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  parses.mockClear();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
});

const render = (props: Props, tick: number) => flushSync(() => root.render(
  createElement("section", { "data-tick": tick }, createElement(MarkdownContent, props)),
));

describe("MarkdownContent 메모", () => {
  it("부모만 다시 그리면 다시 파싱하지 않고 본문이 바뀌면 갱신한다", () => {
    render({ content: "**완료된** 말풍선", enableBlockquoteCopy: true }, 1);
    render({ content: "**완료된** 말풍선", enableBlockquoteCopy: true }, 2);
    expect(parses).toHaveBeenCalledTimes(1);

    render({ content: "**바뀐** 말풍선", enableBlockquoteCopy: true }, 3);
    expect(parses).toHaveBeenCalledTimes(2);
    expect(container.querySelector("strong")?.textContent).toBe("바뀐");
  });

  it("호출부가 매번 새로 만드는 같은 chatImages에는 다시 파싱하지 않는다", () => {
    const representedAttachments: NonNullable<Props["chatImages"]>["representedAttachments"] = [];
    const chatImages = (id: string): Props["chatImages"] => ({
      role: "assistant", layout: "inline", representedAttachments, readContext: { type: "session", id },
    });
    render({ content: "본문", chatImages: chatImages("session-a") }, 1);
    render({ content: "본문", chatImages: chatImages("session-a") }, 2);
    expect(parses).toHaveBeenCalledTimes(1);

    render({ content: "본문", chatImages: chatImages("session-b") }, 3);
    expect(parses).toHaveBeenCalledTimes(2);
  });

  it("콜백이 바뀌면 새 콜백을 쓰도록 다시 그린다", () => {
    render({ content: "본문", onImageClick: () => undefined }, 1);
    render({ content: "본문", onImageClick: () => undefined }, 2);
    expect(parses).toHaveBeenCalledTimes(2);
  });
});
