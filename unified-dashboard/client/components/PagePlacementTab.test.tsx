/** @vitest-environment happy-dom */
import { afterEach, expect, it, vi } from "vitest";
import {
  buttonByText,
  click,
  createDomView,
  enableReactAct,
  waitFor,
  type DomView,
} from "../tests/dom_test_helpers";
import { PagePlacementTab } from "./PagePlacementTab";
import { act } from "react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key.split(".").pop(), i18n: { language: "en" } }),
}));
enableReactAct();
let view: DomView;
afterEach(async () => {
  await view.dispose();
  vi.unstubAllGlobals();
});
const page = {
  id: "a",
  title: "First",
  updatedAt: "2026-01-01",
  suggestion: { folderId: "one", reason: "Team notes" },
};
const data = {
  pages: [page],
  total: 1,
  recent: [],
  folders: [
    { id: "one", name: "Alpha" },
    { id: "two", name: "Beta" },
  ],
  adminIds: [],
  assistants: [{ id: "pas", name: "Helper", preferred: true }],
};
const subjects = { users: [{ id: "u", email: "user@example.test" }] };
async function render(request: typeof fetch) {
  view = createDomView();
  await view.render(<PagePlacementTab request={request} />);
}
it("requires a preview and allows replacing or clearing a suggestion", async () => {
  let finish!: (r: Response) => void;
  const pending = new Promise<Response>((r) => {
    finish = r;
  });
  await render(async (url) =>
    String(url).includes("reach") ? pending : Response.json(String(url).includes("subjects") ? subjects : data),
  );
  expect(buttonByText("place").disabled).toBe(true);
  expect(buttonByText("all").disabled).toBe(true);
  await act(async () => finish(Response.json(subjects)));
  expect(buttonByText("place").disabled).toBe(false);
  await click(buttonByText("Alpha"));
  await click(buttonByText("Beta"));
  expect(buttonByText("Beta")).toBeTruthy();
  await click(buttonByText("clear"));
  expect(buttonByText("choose")).toBeTruthy();
  expect(buttonByText("all").disabled).toBe(true);
});
it("keeps partial failures visible and offers Undo after reopening", async () => {
  let placed = false;
  const second = { ...page, id: "b", title: "Second" };
  const request = vi.fn<typeof fetch>(async (url, init) => {
    if (init?.method === "POST") {
      placed = String(url).endsWith("/place");
      return Response.json({
        results: [{ pageId: "a", ok: true }, ...(placed ? [{ pageId: "b", ok: false }] : [])],
      });
    }
    if (String(url).includes("/access/")) return Response.json(subjects);
    return Response.json({
      ...data,
      pages: placed ? [second] : [page, second],
      recent: placed ? [{ pageId: "a", folderId: "one", title: "First" }] : [],
    });
  });
  await render(request);
  await click(buttonByText("all"));
  await waitFor(() => expect(view.container.textContent).toContain("unchanged Second"));
  expect(buttonByText("undo")).toBeTruthy();
  await view.dispose();
  await render(request);
  await click(buttonByText("undo"));
  expect(placed).toBe(false);
  expect(view.container.textContent).toContain("First");
});
it("sends one authenticated intervention with the suggestion instructions", async () => {
  const send = vi.fn(async () => Response.json({ delivered: true }));
  vi.stubGlobal("fetch", send);
  await render(async (url) => Response.json(String(url).includes("/access/") ? subjects : data));
  await click(buttonByText("ask"));
  await click(buttonByText("send"));
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(
    "/api/sessions/pas/intervene",
    expect.objectContaining({
      credentials: "include",
      method: "POST",
      body: expect.stringContaining("/page-placement/suggestions"),
    }),
  );
  expect(view.container.textContent).toContain("Helper");
});

it.each([
  ["place", 2, 0],
  ["all", 2, 0],
  ["place", 1, 0],
  ["undo", 0, 2],
  ["undo", 1, 1],
  ["undo", 0, 1],
] as const)(
  "keeps focus inside Settings on %s with %i pages and %i recent",
  async (action, count, recentCount) => {
    const pages = [page, { ...page, id: "b", title: "Second" }].slice(0, count);
    const recent = ["c", "d"].slice(0, recentCount).map((pageId) => ({ pageId, folderId: "one", title: pageId }));
    let loaded = false;
    let finish!: () => void;
    await render(async (url, init) => {
      if (String(url).includes("/access/")) return Response.json(subjects);
      if (init?.method === "POST") {
        const { items } = JSON.parse(String(init.body)) as { items: { pageId: string; folderId: string }[] };
        for (const item of items) {
          if (action === "undo") {
            recent.shift();
            pages.push({ ...page, id: item.pageId });
          } else {
            pages.shift();
            recent.push({ ...item, title: item.pageId });
          }
        }
        return Response.json({ results: items.map(({ pageId }) => ({ pageId, ok: true })) });
      }
      if (loaded)
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      loaded = true;
      return Response.json({ ...data, pages, total: pages.length, recent });
    });
    const button = buttonByText(action);
    button.focus();
    await click(button);
    const checkFocus = () => {
      expect(document.activeElement).not.toBe(document.body);
      expect(view.container.contains(document.activeElement)).toBe(true);
    };
    checkFocus();
    await act(async () => finish());
    expect(buttonByText("refresh")).toBeTruthy();
    checkFocus();
  },
);
