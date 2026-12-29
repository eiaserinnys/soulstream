/** @vitest-environment happy-dom */
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetAtomPublicUrlForTests } from "../../../packages/soul-ui/src/hooks/useAtomPublicUrl";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
import { AuditEntriesTab } from "./AuditEntriesTab";

enableReactAct();

afterEach(() => {
  resetAtomPublicUrlForTests();
  vi.unstubAllGlobals();
});

describe("Atom History in audit settings", () => {
  const atomUrl = "https://atom.example.test/app";
  const request = async () => Response.json({ entries: [], next_before: null });

  it.each([
    ["Audit log with Atom available", false, { atom_enabled: true, atom_public_url: atomUrl }, true],
    ["Audit log with Atom disabled", false, { atom_enabled: false, atom_public_url: null }, false],
    ["Audit log without a browser URL", false, { atom_enabled: true, atom_public_url: null }, false],
    ["My activity with Atom available", true, { atom_enabled: true, atom_public_url: atomUrl }, false],
  ] as const)("%s", async (_label, own, status, visible) => {
    const fetchStatus = vi.fn(async () => Response.json(status));
    vi.stubGlobal("fetch", fetchStatus);
    const view = createDomView();

    try {
      await view.render(createElement(AuditEntriesTab, { own, request }));
      const link = view.container.querySelector("a");
      if (visible) {
        expect(link?.getAttribute("href")).toBe(atomUrl);
        expect(link?.target).toBe("_blank");
        expect(link?.relList.contains("noopener")).toBe(true);
      } else {
        expect(link).toBeNull();
      }
      if (own) expect(fetchStatus).not.toHaveBeenCalled();
      else expect(fetchStatus).toHaveBeenCalledWith("/api/status");
    } finally {
      await view.dispose();
    }
  });
});
