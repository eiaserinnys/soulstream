import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  CustomViewIframe,
  renderCustomViewFragment,
  renderCustomViewSrcDoc,
} from "./CustomViewRenderer";
import { customViewCsp } from "../lib/custom-view-binding";

describe("CustomViewRenderer", () => {
  it("renders a sandboxed iframe without same-origin access", () => {
    const markup = renderToStaticMarkup(createElement(CustomViewIframe, {
      html: "<main></main>",
      title: "Demo",
    }));

    expect(markup).toContain('sandbox="allow-scripts"');
    expect(markup).not.toContain("allow-same-origin");
  });

  it("injects the strict custom view CSP into srcdoc", () => {
    const srcDoc = renderCustomViewSrcDoc("<h1>Demo</h1>");

    expect(srcDoc).toContain("http-equiv=\"Content-Security-Policy\"");
    expect(srcDoc).toContain(customViewCsp());
    expect(customViewCsp()).toContain("frame-src 'none';");
  });

  it("emits exactly one frame-src directive containing only the origin allowlist", () => {
    const frameDirectives = customViewCsp(["https://pages.example.test"])
      .split(";")
      .map((directive) => directive.trim())
      .filter((directive) => directive.startsWith("frame-src "));

    expect(frameDirectives).toEqual([
      "frame-src https://pages.example.test",
    ]);
  });

  it("escapes whitelisted soul-bind values before srcdoc injection", () => {
    const srcDoc = renderCustomViewSrcDoc(
      '<div><soul-bind kind="task-item" id="item-1" field="title"></soul-bind></div>',
      {
        taskItems: {
          "item-1": {
            title: '<img src=x onerror="alert(1)">',
          },
        },
        tasks: {},
        sessions: {},
      },
    );

    expect(srcDoc).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(srcDoc).not.toContain('<img src=x onerror="alert(1)">');
  });

  it("ignores non-whitelisted soul-bind fields", () => {
    const html = renderCustomViewFragment(
      '<soul-bind kind="session" id="s1" field="token"></soul-bind>',
      {
        taskItems: {},
        tasks: {},
        sessions: {
          s1: {
            title: "Visible",
            status: "running",
          },
        },
      },
    );

    expect(html).toBe("");
  });
});

it("uses only configured frame origins and blocks frames when unset", () => {
  expect(renderCustomViewSrcDoc("<p>test</p>", undefined, ["https://pages.example.test"])).toContain("frame-src https://pages.example.test;");
  expect(renderCustomViewSrcDoc("<p>test</p>", undefined, [])).toContain("frame-src 'none';");
});
