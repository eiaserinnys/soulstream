/** @vitest-environment happy-dom */
import { act, useMemo, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DashboardInternalLinks, useDashboardInternalLinks, useRegisterDashboardLinkOpeners, type DashboardLinkOpeners } from "./DashboardInternalLinks";
import { type InternalLinkTarget, useInternalLinkClick } from "@seosoyoung/soul-ui";
import { MarkdownContent } from "@seosoyoung/soul-ui/components/MarkdownContent";
import { CardEvidence } from "./CardEvidence";
import { InternalLinkViewers } from "./InternalLinkViewers";
import { createDomView, enableReactAct, settle, type DomView } from "../tests/dom_test_helpers";

const mocks = vi.hoisted(() => ({
  notify: vi.fn(),
  fetchDocument: vi.fn(),
  navigate: vi.fn(),
  refreshAuthStatus: vi.fn(async () => {}),
}));

vi.mock("@seosoyoung/soul-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@seosoyoung/soul-ui")>();
  return {
    ...actual,
    useAuth: () => ({ refreshAuthStatus: mocks.refreshAuthStatus }),
  };
});
vi.mock("./use-v3-notifications", () => ({
  useV3Notifications: () => ({ toast: null, notify: mocks.notify, notifyWriteFailure: vi.fn() }),
}));
vi.mock("../dashboard-navigation", () => ({
  navigateDashboard: (...args: unknown[]) => mocks.navigate(...args),
}));
vi.mock("@seosoyoung/soul-ui/lib/markdown-document-operations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@seosoyoung/soul-ui/lib/markdown-document-operations")>();
  return {
    ...actual,
    fetchMarkdownDocument: mocks.fetchDocument,
    updateMarkdownDocument: vi.fn(),
    deleteMarkdownDocument: vi.fn(),
  };
});

enableReactAct();

function Link({ href }: { href: string }) {
  const onClick = useInternalLinkClick();
  return <a href={href} target="_blank" rel="noopener noreferrer" onClick={onClick}>open</a>;
}

function LinkState() {
  const { selectedDocumentId, selectedImage } = useDashboardInternalLinks();
  return <div data-testid="link-state" data-document={selectedDocumentId ?? ""} data-image={selectedImage?.src ?? ""}/>;
}

function Register({ openers }: { openers: DashboardLinkOpeners }) {
  useRegisterDashboardLinkOpeners(openers);
  return null;
}

function RegisterViewers() {
  const { openDocument, openImage } = useDashboardInternalLinks();
  const openers = useMemo<DashboardLinkOpeners>(() => ({
    document: (target: InternalLinkTarget) => target.kind === "document" ? openDocument(target.documentId) : false,
    attachment: (target: InternalLinkTarget, href: string) => target.kind === "attachment" && target.isImage
      ? openImage(href)
      : false,
  }), [openDocument, openImage]);
  return <Register openers={openers}/>;
}

describe("DashboardInternalLinks", () => {
  let view: DomView | undefined;

  function unmount() {
    view?.disposeSync();
    view = undefined;
  }

  async function mount(children: ReactNode, className = "v3-shell") {
    view = createDomView();
    view.container.className = className;
    await view.render(<DashboardInternalLinks>{children}</DashboardInternalLinks>);
    return view.container.querySelector("a")!;
  }

  const anchorIn = () => view!.container.querySelector("a")!;
  const linkState = (name: string) => view!.container.querySelector("[data-testid=link-state]")?.getAttribute(name);

  const render = (href: string, registerViewers = false, customOpeners?: DashboardLinkOpeners) => mount(<>
    {registerViewers ? <RegisterViewers/> : null}
    {customOpeners ? <Register openers={customOpeners}/> : null}
    <Link href={href}/>
    <LinkState/>
  </>);

  const renderMarkdownLink = (content: string, className?: string) => mount(<>
    <InternalLinkViewers />
    <MarkdownContent content={content} />
  </>, className);

  async function waitForViewer(assertion: () => void) {
    await vi.waitFor(async () => {
      await settle();
      assertion();
    });
  }

  afterEach(() => {
    unmount();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  async function click(anchor: HTMLAnchorElement) {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    await act(async () => {
      anchor.dispatchEvent(event);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return event;
  }

  it("dispatches registered target kinds and falls back to the shared internal path", async () => {
    const cardOpener = vi.fn(() => true);
    const openers = { card: cardOpener };
    const anchor = await render("/?card=card-1", false, openers);
    await click(anchorIn());
    expect(cardOpener).toHaveBeenCalledWith({ kind: "card", cardId: "card-1" }, "/?card=card-1", "open");
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(anchor.getAttribute("href")).toBe("/?card=card-1");

    unmount();
    await render("/?folder=folder-1");
    await click(anchorIn());
    expect(mocks.navigate).toHaveBeenCalledWith("/?folder=folder-1");
  });

  it("selects a document immediately without querying it", async () => {
    await render("/api/markdown-documents/doc-1", true);
    await click(anchorIn());
    expect(linkState("data-document")).toBe("doc-1");

    expect(mocks.fetchDocument).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("opens a moved document from its original card evidence link", async () => {
    const request = vi.fn(async () => Response.json({
      id: "doc-1", folderId: "destination", title: "Moved document", body: "Original evidence",
    }));
    vi.stubGlobal("fetch", request);
    function Evidence() {
      const onInternalLinkClick = useInternalLinkClick();
      return <CardEvidence
        evidence={[{ type: "link", url: "/?document=doc-1", label: "Document evidence" }]}
        onInternalLinkClick={onInternalLinkClick} onOpenImage={vi.fn()}
      />;
    }

    const anchor = await mount(<><InternalLinkViewers/><Evidence/></>);
    await click(anchor);
    await waitForViewer(() => {
      expect(request).toHaveBeenCalledWith("/api/markdown-documents/doc-1", expect.anything());
      expect(document.body.querySelector('[data-testid="internal-document-dialog"]')?.textContent)
        .toContain("Original evidence");
    });
  });

  it("closes the document before opening another screen", async () => {
    const cardOpener = vi.fn(() => true);
    const anchor = await render("/?document=doc-1", true, { card: cardOpener });
    await click(anchor);
    anchor.href = "/?card=card-1";
    await click(anchor);
    expect(linkState("data-document")).toBe("");
    expect(cardOpener).toHaveBeenCalled();
  });

  it("opens an image only after load and reports an image error", async () => {
    class LoadedImage {
      onload: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.(new Event("load")));
      }
    }
    vi.stubGlobal("Image", LoadedImage);
    await render("/api/attachments/files?nodeId=node-1&path=%2Fcapture.png", true);
    await click(anchorIn());
    expect(linkState("data-image"))
      .toBe("/api/attachments/files?nodeId=node-1&path=%2Fcapture.png");

    class FailedImage extends LoadedImage {
      override set src(_value: string) {
        queueMicrotask(() => this.onerror?.(new Event("error")));
      }
    }
    vi.stubGlobal("Image", FailedImage);
    unmount();
    await render("/api/attachments/files?nodeId=node-1&path=%2Fmissing.png", true);
    await click(anchorIn());
    expect(linkState("data-image")).toBe("");
    expect(mocks.notify).toHaveBeenCalledWith("이미지를 불러오지 못했습니다.");
  });

  it("opens a rendered Markdown attachment link in the shared viewer", async () => {
    const markdown = "# Attachment popup\n\nThis came from the attachment.";
    const bytes = new TextEncoder().encode(markdown);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === "/api/attachments/attachment-markdown?context_type=session&context_id=session-1") {
        return Response.json({
          descriptor: {
            attachment_id: "attachment-markdown",
            name: "report.md",
            mime_type: "text/markdown",
            byte_size: bytes.byteLength,
            checksum_sha256: null,
            width: null,
            height: null,
            preview_kind: "text",
            preview_mime_type: "text/markdown",
          },
          upload_status: "committed",
        });
      }
      if (url.startsWith("/api/attachments/attachment-markdown/content")) {
        expect((init?.headers as Record<string, string> | undefined)?.Range).toBe(`bytes=0-${bytes.byteLength - 1}`);
        return new Response(markdown, {
          status: 206,
          headers: {
            "Content-Range": `bytes 0-${bytes.byteLength - 1}/${bytes.byteLength}`,
            "Content-Length": String(bytes.byteLength),
            "Content-Type": "text/markdown",
          },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const anchor = await renderMarkdownLink("[보고서](/api/attachments/attachment-markdown/content?context_type=session&context_id=session-1)", "");

    const event = await click(anchor);

    expect(event.defaultPrevented).toBe(true);
    await waitForViewer(() => {
      expect(document.body.querySelector(".chat-attachment-markdown h1")?.textContent).toBe("Attachment popup");
    });
    expect(document.body.querySelector(".chat-image-viewer-title")?.textContent).toBe("report.md");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/attachments/attachment-markdown?context_type=session&context_id=session-1",
      expect.objectContaining({ credentials: "same-origin" }),
    );
  });

  it("uses the link label as the viewer title when attachment metadata returns 404", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);

    const anchor = await renderMarkdownLink("[보고서](/api/attachments/attachment-missing/content?context_type=session&context_id=session-1)");
    const event = await click(anchor);
    expect(event.defaultPrevented).toBe(true);
    await waitForViewer(() => {
      expect(document.body.querySelector(".chat-image-viewer-title")?.textContent).toBe("보고서");
      expect(document.body.textContent).toContain("첨부를 찾을 수 없습니다.");
    });
  });
});
