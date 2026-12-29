/** @vitest-environment happy-dom */
import { act } from "react";
import { expect, it, vi } from "vitest";
import { createDomView, enableReactAct } from "../../tests/dom_test_helpers";
import { AtomSettingsTab } from "./AtomSettingsTab";
import { visibleConfigTabs } from "./configTabs";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("puts Atom in the Admin agents settings group", () => {
  expect(visibleConfigTabs(false, key => key).some(tab => tab.id === "atom")).toBe(false);
  expect(visibleConfigTabs(true, key => key).find(tab => tab.id === "atom")?.group).toBe("agents");
});

it("submits the key once and refreshes the redacted connection", async () => {
  enableReactAct();
  const view = createDomView();
  let saved = false;
  const request = vi.fn<typeof fetch>(async (path, options) => {
    if (path === "/api/admin/atom/person-keys") return Response.json(saved ? [] : rows);
    if (path === "/api/admin/atom/branches") return Response.json([]);
    if (options?.method === "PUT") {
      saved = true;
      return new Response(null, { status: 204 });
    }
    return Response.json(saved
      ? { enabled: true, version: 1, state: "connected", issuer: "none" }
      : { enabled: true, version: null, state: "disconnected" });
  });
  try {
    await view.render(<AtomSettingsTab request={request} />);
    expect(view.container.textContent).toContain("settings.atom.intro");
    const input = view.container.querySelector<HTMLInputElement>('input[type="password"]')!;
    input.value = "fixture_key";
    await act(async () => input.form!.requestSubmit());
    expect(request.mock.calls.find(([, options]) => options?.method === "PUT")).toEqual(["/api/admin/atom/connection", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: null, key: "fixture_key" }),
    }]);
    expect(request.mock.calls.filter(([url]) => url === keysPath)).toHaveLength(2);
    expect(view.container.textContent).toContain(personal + "empty");
    expect(input.value).toBe("");
    expect(view.container.textContent).toContain("settings.atom.issuer.none");
    expect(view.container.textContent).not.toContain("fixture_key");
  } finally {
    await view.dispose();
  }
});

it("keeps existing mappings visible while Atom is unavailable", async () => {
  enableReactAct();
  const view = createDomView();
  const request = vi.fn<typeof fetch>(async () => Response.json({
    enabled: true, version: 2, state: "unavailable",
    folders: [{ id: "folder", name: "Folder title" }],
    mappings: [{ folderId: "folder", branchId: "branch", branchTitle: "Saved branch" }],
  }));
  try {
    await view.render(<AtomSettingsTab request={request} />);
    expect(view.container.textContent).toContain("settings.atom.state.unavailable");
    expect(view.container.textContent).toContain("Saved branch");
    expect(view.container.textContent).not.toContain("settings.atom.error.branch_missing");
  } finally {
    await view.dispose();
  }
});

it("loads child branches on demand and retries a failed branch read", async () => {
  enableReactAct();
  const view = createDomView();
  const root = { id: "north", title: "North", hasChildren: true };
  const child = { id: "rules", title: "Rules", hasChildren: false };
  let failed = true;
  const request = vi.fn<typeof fetch>(async path => {
    if (path === "/api/admin/atom/branches") return Response.json([root]);
    if (path === "/api/admin/atom/branches?parent=north") {
      return failed ? new Response(null, { status: 502 }) : Response.json([child]);
    }
    return Response.json({
      enabled: true, version: 2, state: "connected",
      mappings: [{ folderId: "folder", branchId: child.id, branchTitle: "North / Rules" }],
    });
  });
  const button = (name: string) => [...view.container.querySelectorAll("button")]
    .find(element => element.textContent === "settings.atom." + name)!;
  try {
    await view.render(<AtomSettingsTab request={request} />);
    expect(request.mock.calls.map(([path]) => path)).toEqual(["/api/admin/atom", "/api/admin/atom/person-keys", "/api/admin/atom/branches"]);
    const select = view.container.querySelectorAll("select")[1]!;
    await act(async () => {
      select.value = root.id;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("openBranch").click());
    expect(view.container.textContent).toContain("settings.atom.state.connected");
    expect(view.container.textContent).toContain("settings.atom.error.branch_load");
    expect(view.container.textContent).toContain("North / Rules");
    failed = false;
    await act(async () => button("retry").click());
    expect([...select.options].find(option => option.value === child.id)?.disabled).toBe(true);
    await act(async () => button("parentBranch").click());
    expect(select.value).toBe(root.id);
  } finally {
    await view.dispose();
  }
});

it("warns before saving a key for a changed server", async () => {
  enableReactAct();
  const view = createDomView();
  const request = vi.fn<typeof fetch>(async () => Response.json({
    enabled: true, version: 2, state: "server_changed",
  }));
  try {
    await view.render(<AtomSettingsTab request={request} />);
    expect(view.container.querySelector("form")?.textContent).toContain("settings.atom.serverChangedDetail");
  } finally {
    await view.dispose();
  }
});

it("requires acknowledgment of losses and shows changed and manually retained access", async () => {
  enableReactAct();
  const view = createDomView();
  const branch = { id: "branch", label: "Knowledge", folder: "Project" };
  const preview = {
    fingerprint: "first",
    changes: [{ email: "loses@example.test", node_id: branch.id, before: "read", after: "none", direction: "loss" }],
    retained: [{ email: "keeps@example.test", node_id: branch.id, before: "read", after: "read", access: "read", reasons: ["own_grant"] }],
    everyone: [], accounts: [], shortfalls: [], problems: [],
  };
  const request = vi.fn<typeof fetch>(async (url) => {
    if (url === "/api/admin/atom/branches") return Response.json([]);
    if (url === "/api/admin/atom/sync/preview") return Response.json({ state: "preview", version: 1, preview, branches: [branch] });
    if (url === "/api/admin/atom/sync/apply") return Response.json({
      state: "changed", version: 1, preview: { ...preview, fingerprint: "changed" }, branches: [branch],
    });
    return Response.json({ enabled: true, version: 1, state: "connected", issuer: "same" });
  });
  const button = (key: string) => [...view.container.querySelectorAll("button")]
    .find(item => item.textContent === `settings.atom.sync.${key}`);
  try {
    await view.render(<AtomSettingsTab request={request} />);
    expect(button("apply")).toBeUndefined();
    await act(async () => button("start")!.click());
    expect(button("apply")!.disabled).toBe(true);
    expect(view.container.textContent).toContain("keeps@example.test · Project · Knowledge");
    expect(view.container.textContent).toContain("settings.atom.sync.reason.own_grant");
    expect(view.container.textContent?.split("settings.atom.sync.retained")[0]).not.toContain("keeps@example.test");
    await act(async () => view.container.querySelector<HTMLInputElement>('input[type="checkbox"]:not([aria-hidden="true"])')!.click());
    await act(async () => button("apply")!.click());
    expect(view.container.textContent).toContain("settings.atom.sync.changed");
    expect(button("apply")!.disabled).toBe(true);
    expect(request.mock.calls.filter(([url]) => url === "/api/admin/atom/sync/apply")).toHaveLength(1);
  } finally {
    await view.dispose();
  }
});

it("shows unchanged public grants as retained in the preview and applied result", async () => {
  enableReactAct();
  const view = createDomView();
  const branch = { id: "public", label: "Handbook", folder: "Engineering" };
  const preview = {
    fingerprint: "reviewed",
    changes: [], retained: [], accounts: [], shortfalls: [], problems: [],
    everyone: [
      { node_id: branch.id, before: "read", after: "read" },
      { node_id: "private", before: "none", after: "none" },
    ],
  };
  const request = vi.fn<typeof fetch>(async (url) => {
    if (url === "/api/admin/atom/branches") return Response.json([]);
    const details = { version: 1, preview, branches: [branch] };
    if (url === "/api/admin/atom/sync/preview") return Response.json({ ...details, state: "preview" });
    if (url === "/api/admin/atom/sync/apply") return Response.json({ ...details, state: "applied" });
    return Response.json({ enabled: true, version: 1, state: "connected", issuer: "same" });
  });
  const button = (key: string) => [...view.container.querySelectorAll("button")]
    .find(item => item.textContent === `settings.atom.sync.${key}`);
  const assertRetained = () => {
    const retained = [...view.container.querySelectorAll("h4")]
      .find(item => item.textContent === "settings.atom.sync.retained")?.parentElement;
    expect(retained?.querySelectorAll("li")).toHaveLength(1);
    expect(retained?.textContent).toContain("settings.atom.sync.publicAudience · Engineering · Handbook · settings.atom.sync.access.read · settings.atom.sync.reason.public");
    expect(retained?.textContent).toContain("settings.atom.sync.removeManual");
    expect(view.container.textContent).not.toContain("settings.atom.sync.everyone");
  };
  try {
    await view.render(<AtomSettingsTab request={request} />);
    await act(async () => button("start")!.click());
    assertRetained();
    expect(button("apply")?.disabled).toBe(false);
    await act(async () => button("apply")!.click());
    expect(view.container.textContent).toContain("settings.atom.sync.applied");
    assertRetained();
  } finally {
    await view.dispose();
  }
});

it("turns a profile's own key on and chooses whose access it follows", async () => {
  enableReactAct();
  const view = createDomView();
  const profile = { id: "builder", name: "Builder", agents: ["Reviewer"], enabled: false, current: "shared",
    follow: { kind: "nobody", id: null, name: null, state: "ok" } };
  const bodies: unknown[] = [];
  let connected = true;
  const request = vi.fn<typeof fetch>(async (url, options) => {
    if (url === "/api/admin/atom/branches") return Response.json([]);
    if (url === "/api/admin/atom/profile-key") {
      bodies.push(JSON.parse(String(options?.body)));
      return new Response(null, { status: 204 });
    }
    return Response.json(connected ? { enabled: true, version: 3, state: "connected", issuer: "same",
      profiles: [profile, { ...profile, id: "gone", name: "Gone", enabled: true, current: "own",
        follow: { kind: "user", id: null, name: null, state: "missing" } }],
      people: [{ id: "person", name: "Alex", email: "alex@example.test", admin: false }],
      groups: [{ id: "team", name: "Team" }] }
      : { enabled: true, version: null, state: "disconnected", profiles: [{ ...profile, enabled: true, current: "own" }] });
  });
  const button = (key: string, root: Element = view.container) =>
    [...root.querySelectorAll("button")].find(item => item.textContent === `settings.atom.${key}`);
  try {
    await view.render(<AtomSettingsTab request={request} />);
    const section = view.container.querySelector('[aria-label="settings.atom.keys.title"]')!;
    expect(section.textContent).toContain("Builder");
    expect(section.textContent).toContain("Reviewer");
    expect(section.textContent).toContain("settings.atom.keys.state.off.shared");
    expect(section.textContent).toContain("settings.atom.keys.follow.missing");
    await act(async () => button("change", section)!.click());
    await act(async () => section.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(button("keys.save", section)!.disabled).toBe(true);
    const select = section.querySelector("select")!;
    await act(async () => {
      select.value = "group:team";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("keys.save", section)!.click());
    expect(bodies).toEqual([{ version: 3, profileId: "builder", enabled: true, follow: { kind: "group", id: "team" } }]);
    expect(section.querySelector("form")).toBeNull();
  } finally {
    await view.dispose();
  }

  connected = false;
  const offline = createDomView();
  try {
    await offline.render(<AtomSettingsTab request={request} />);
    expect(button("change", offline.container)).toBeUndefined();
    await act(async () => button("keys.turnOff", offline.container)!.click());
    expect(bodies.at(-1)).toEqual({ version: null, profileId: "builder", enabled: false });
  } finally {
    await offline.dispose();
  }
});

it("lists agents that lose access before people, and keys that keep access by hand", async () => {
  enableReactAct();
  const view = createDomView();
  const key = { agents: ["Reviewer"], wholeTree: false, grants: [{ node_id: "branch", level: "read" }],
    follow: { kind: "group", name: "Team", state: "ok" } };
  const preview = {
    fingerprint: "reviewed", everyone: [], shortfalls: [], problems: [],
    changes: [
      { subject: "user", email: "person@example.test", node_id: "branch", before: "read", after: "none", direction: "loss" },
      { subject: "key", agent_id: "loses", node_id: "branch", before: "write", after: "read", direction: "loss" },
    ],
    retained: [{ subject: "key", agent_id: "keeps", node_id: "branch", before: "read", after: "read", access: "read", reasons: ["own_grant"] }],
    accounts: [{ subject: "key", agent_id: "back", created: false, takeover: false, is_active: false }],
  };
  const keys = [
    { ...key, agentId: "moves", profile: "Moving", action: "move" },
    { ...key, agentId: "loses", profile: "Losing", action: "stay" },
    { ...key, agentId: "keeps", profile: "Keeping", action: "stay", follow: { kind: "user", name: "Alex", state: "disabled" } },
    { ...key, agentId: "back", profile: "Returning", action: "return" },
  ];
  const request = vi.fn<typeof fetch>(async (url) => {
    if (url === "/api/admin/atom/branches") return Response.json([]);
    const details = { version: 1, preview, keys, branches: [{ id: "branch", label: "Handbook" }] };
    if (url === "/api/admin/atom/sync/preview") return Response.json({ ...details, state: "preview" });
    if (url === "/api/admin/atom/sync/apply") return Response.json({ ...details, state: "applied" });
    return Response.json({ enabled: true, version: 1, state: "connected", issuer: "same", profiles: [] });
  });
  const button = (name: string) => [...view.container.querySelectorAll("button")]
    .find(item => item.textContent === `settings.atom.sync.${name}`);
  const part = (name: string) => [...view.container.querySelectorAll("h4")]
    .find(item => item.textContent === `settings.atom.sync.${name}`)?.parentElement?.textContent;
  try {
    await view.render(<AtomSettingsTab request={request} />);
    await act(async () => button("start")!.click());
    const headings = [...view.container.querySelectorAll("h4")].map(item => item.textContent);
    expect(headings.slice(0, 2)).toEqual(["settings.atom.sync.keyLosses", "settings.atom.sync.losses"]);
    expect(part("keyLosses")).toContain("Moving (Reviewer)");
    expect(part("keyLosses")).toContain("Losing (Reviewer) · Handbook");
    expect(part("keyLosses")).not.toContain("person@example.test");
    expect(part("losses")).toContain("person@example.test");
    expect(part("keyChanges")).toContain("Returning (Reviewer) · settings.atom.sync.key.return");
    expect(part("retained")).toContain("Keeping (Reviewer) · Handbook · settings.atom.sync.access.read · settings.atom.sync.reason.own_grant");
    expect(part("problems")).toContain("Keeping (Reviewer) · settings.atom.sync.key.disabled");
    expect(part("accounts")).toBeUndefined();
    expect(button("apply")!.disabled).toBe(true);
    await act(async () => view.container.querySelector<HTMLInputElement>('input[type="checkbox"]:not([aria-hidden="true"])')!.click());
    await act(async () => button("apply")!.click());
    expect(part("appliedKeyLosses")).toContain("Moving (Reviewer)");
    expect(part("retained")).toContain("Keeping (Reviewer)");
  } finally {
    await view.dispose();
  }
});

it.each([["move", "sandbox"], ["renew", "sandbox"], ["return", "sandboxReturn"]])(
  "requires acknowledgment when only sandbox access is lost (%s, following an Admin)",
  async (action, text) => {
    enableReactAct();
    const view = createDomView();
    const preview = { fingerprint: "reviewed", everyone: [], shortfalls: [], problems: [], changes: [], retained: [], accounts: [] };
    const keys = [{ agentId: "copy", profile: "Copy", agents: ["Reviewer"], action, losesSandbox: true, wholeTree: true, grants: [],
      follow: { kind: "user", name: "Admin", state: "ok" } }];
    const request = vi.fn<typeof fetch>(async (url) => {
      if (url === "/api/admin/atom/branches") return Response.json([]);
      if (String(url).startsWith("/api/admin/atom/sync/")) {
        return Response.json({ version: 1, preview, keys, branches: [], state: String(url).endsWith("apply") ? "applied" : "preview" });
      }
      return Response.json({ enabled: true, version: 1, state: "connected", issuer: "same", profiles: [] });
    });
    const button = (name: string) => [...view.container.querySelectorAll("button")]
      .find(item => item.textContent === `settings.atom.sync.${name}`);
    try {
      await view.render(<AtomSettingsTab request={request} />);
      await act(async () => button("start")!.click());
      const losses = view.container.querySelector("h4")!;
      expect(losses.textContent).toBe("settings.atom.sync.keyLosses");
      expect(losses.parentElement!.textContent).toContain(`Copy (Reviewer) · settings.atom.sync.key.${text}`);
      expect(view.container.textContent).toContain(`settings.atom.sync.key.${action}`);
      expect(button("apply")!.disabled).toBe(true);
      await act(async () => view.container.querySelector<HTMLInputElement>('input[type="checkbox"]:not([aria-hidden="true"])')!.click());
      expect(button("apply")!.disabled).toBe(false);
      await act(async () => button("apply")!.click());
      const [, options] = request.mock.calls.find(([url]) => url === "/api/admin/atom/sync/apply")!;
      expect(JSON.parse(String(options?.body))).toMatchObject({ acknowledged: true });
    } finally {
      await view.dispose();
    }
  },
);

it("requires an import decision and sends the previewed per-folder exclusions", async () => {
  enableReactAct();
  const view = createDomView();
  const folder = { id: "test-folder", name: "Test folder", cards: 1, sessions: 2 };
  const another = { ...folder, id: "other-folder", name: "Other folder" };
  let decision: "imported" | null = null;
  const request = vi.fn<typeof fetch>(async (url, options) => {
    if (url === "/api/admin/atom/branches") return Response.json([]);
    if (url === "/api/admin/atom/import/preview") {
      const { excluded } = JSON.parse(String(options?.body));
      return Response.json({
        state: "preview", version: 1, fingerprint: excluded.length ? "excluded" : "full",
        people: [{ userId: "user", email: "person@example.test", offers: [folder, another], closed: [],
          changes: (excluded.length ? [another] : [folder, another]).map(row => ({ ...row, before: "none", after: "view" })) }],
        retained: [], empty: false,
      });
    }
    if (url === "/api/admin/atom/import/apply") {
      expect(JSON.parse(String(options?.body))).toEqual({
        version: 1, fingerprint: "excluded", excluded: [{ userId: "user", folderId: folder.id }],
      });
      decision = "imported";
      return Response.json({ state: "imported" });
    }
    return Response.json({ enabled: true, version: decision ? 2 : 1,
      state: "connected", issuer: "same", importDecision: decision,
      mappings: [{ folderId: folder.id, branchId: "branch", branchTitle: "Branch" }] });
  });
  const button = (key: string) => [...view.container.querySelectorAll("button")]
    .find(item => item.textContent === `settings.atom.${key}`);
  try {
    await view.render(<AtomSettingsTab request={request} />);
    expect(button("sync.start")).toBeUndefined();
    await act(async () => button("import.offer")!.click());
    await act(async () => view.container.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
    expect(view.container.textContent).toContain("settings.atom.import.excluded");
    expect(button("sync.start")).toBeUndefined();
    await act(async () => button("import.accept")!.click());
    expect(button("import.offer")).toBeUndefined();
    expect(button("sync.start")).toBeDefined();
  } finally {
    await view.dispose();
  }
});

it.each(["retained grant", "closed folder", "nothing to review"])(
  "handles an empty import preview with %s",
  async scenario => {
    enableReactAct();
    const view = createDomView();
    const autoComplete = scenario === "nothing to review";
    const request = vi.fn<typeof fetch>(async url => {
      if (url === "/api/admin/atom/branches") return Response.json([]);
      if (url === "/api/admin/atom/import/preview") return Response.json({
        state: "preview", version: 1, fingerprint: "empty", empty: true, autoComplete,
        retained: scenario === "retained grant" ? [
          { grant: { id: "grant", node_id: "branch", level: "read" }, reason: "soulstream_admin" },
        ] : [],
        people: scenario === "closed folder" ? [{
          userId: "user", email: "person@example.test", offers: [], changes: [],
          closed: [{ id: "folder", name: "Blocked folder", reason: "atom_none" }],
        }] : [],
      });
      if (url === "/api/admin/atom/import/apply") return Response.json({ state: "imported" });
      if (url === "/api/admin/atom/import/skip") return Response.json({ state: "skipped" });
      return Response.json({ enabled: true, version: 1, state: "connected", issuer: "same",
        importDecision: null, mappings: [{ folderId: "folder", branchId: "branch", branchTitle: "Branch" }] });
    });
    const button = (key: string) => [...view.container.querySelectorAll("button")]
      .find(item => item.textContent === `settings.atom.import.${key}`);
    const count = (action: string) => request.mock.calls.filter(([url]) =>
      url === `/api/admin/atom/import/${action}`).length;
    try {
      await view.render(<AtomSettingsTab request={request} />);
      await act(async () => button("offer")!.click());
      expect(count("apply")).toBe(autoComplete ? 1 : 0);
      if (autoComplete) return;

      expect(button("finish")).toBeDefined();
      expect(button("skip")).toBeDefined();
      expect(view.container.textContent).toContain(scenario === "closed folder"
        ? "Blocked folder" : "settings.atom.import.reason.soulstream_admin");
      const action = scenario === "closed folder" ? "skip" : "apply";
      await act(async () => button(action === "skip" ? "skip" : "finish")!.click());
      expect(count(action)).toBe(1);
    } finally {
      await view.dispose();
    }
  },
);

it("gates Auto-sync on the first manual sync and shows overdue changes", async () => {
  enableReactAct();
  vi.stubGlobal("PointerEvent", MouseEvent);
  const view = createDomView();
  let available = false;
  let version = 2;
  let enabled = false;
  let behindSince: string | null = null;
  const request = vi.fn<typeof fetch>(async (path, options) => {
    if (path === "/api/admin/atom/branches") return Response.json([]);
    if (path === "/api/admin/atom/auto-sync" && options?.method === "PUT") {
      const update = JSON.parse(String(options.body));
      if (update.version !== version) return Response.json({ code: "stale_version" }, { status: 409 });
      enabled = update.enabled;
      return new Response(null, { status: 204 });
    }
    if (String(path).endsWith("/preview") || String(path).endsWith("/apply")) {
      const applied = String(path).endsWith("/apply");
      const previewVersion = version;
      if (applied && !available) {
        available = true;
        version++;
      }
      return Response.json({
        state: applied ? "applied" : "preview", version: previewVersion, branches: [],
        preview: { fingerprint: "f".repeat(64), changes: [], retained: [], everyone: [], shortfalls: [], accounts: [], problems: [] },
      });
    }
    return Response.json({
      enabled: true, version, state: "connected", issuer: "same", importDecision: "imported", handoverPending: !available,
      mappings: [{ folderId: "folder", branchId: "branch", branchTitle: "Branch" }],
      autoSync: { enabled, available, behindSince, lastSyncAt: null,
        error: behindSince ? "unavailable" : null, problems: [] },
    });
  });
  const button = (label: string) => [...view.container.querySelectorAll("button")]
    .find(element => element.textContent === label)!;
  const toggle = () => view.container.querySelector<HTMLButtonElement>('[role="switch"]')!;
  try {
    await view.render(<AtomSettingsTab request={request} />);
    expect(toggle().getAttribute("aria-disabled")).toBe("true");
    expect(view.container.textContent).toContain("settings.atom.autoSync.unavailable");
    await act(async () => button("settings.atom.sync.start").click());
    await act(async () => button("settings.atom.sync.apply").click());
    expect(toggle().getAttribute("aria-disabled")).not.toBe("true");
    expect(view.container.textContent).toContain("settings.atom.sync.applied");
    await act(async () => toggle().click());
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(view.container.textContent).toContain("settings.atom.autoSync.current");
    expect(request.mock.calls.find(([path, options]) => path === "/api/admin/atom/auto-sync" && options?.method === "PUT")?.[1]?.body)
      .toBe(JSON.stringify({ version: 3, enabled: true }));
    behindSince = "2026-12-25T05:00:00Z";
    await act(async () => button("settings.atom.sync.start").click());
    await act(async () => button("settings.atom.sync.apply").click());
    expect(view.container.textContent).toContain("settings.atom.autoSync.behind");
    expect(view.container.textContent).toContain("settings.atom.autoSync.retry");
  } finally {
    vi.unstubAllGlobals();
    await view.dispose();
  }
});

const keysPath = "/api/admin/atom/person-keys";
const states = ["working", "next_use", "disconnected", "server_changed", "duplicate", "no_link", "person_off", "admin_off"];
const rows = states.map(state => ({ state, name: "Name " + state, user_id: state, updated_at: "2026-01-01T00:00:00Z" }));
const personal = "settings.atom.personal.";
async function withKeys(handler: typeof fetch, check: (section: HTMLElement) => Promise<void>, state = "connected") {
  enableReactAct();
  const view = createDomView();
  try {
    await view.render(<AtomSettingsTab request={async (url, options) => {
      if (String(url).startsWith(keysPath)) return handler(url, options);
      if (url === "/api/admin/atom") return Response.json({ enabled: state !== "disabled", state, version: 1 });
      return Response.json([]);
    }} />);
    expect(view.container.textContent).toContain("settings.atom.connection");
    await check(view.container.querySelector<HTMLElement>('section[aria-label="settings.atom.personal.title"]')!);
  } finally {
    await view.dispose();
  }
}

it("orders Admin stops first and reissues once before refreshing", async () => {
  let reads = 0;
  const post = vi.fn(async () => Response.json({ result: true }));
  await withKeys(async (url, options) => url === keysPath ? Response.json(reads++ ? rows.slice(0,1) : rows) :
    postRequest(url, options), async section => {
    const items = section.querySelectorAll("li");
    ["admin_off", ...states.slice(0,-1)].forEach((state, i) => {
      expect(items[i].textContent).toContain(personal + "state." + state);
      expect(!!items[i].querySelector("button")).toBe(i === 0);
    });
    expect(items[0].textContent).toContain(personal + "changed");
    await act(async () => section.querySelector("button")!.click());
    expect(post).toHaveBeenCalledTimes(1);
    expect(reads).toBe(2);
    expect(section.textContent).toContain(personal + "state.working");
    expect(section.querySelector("button")).toBeNull();
  });
  async function postRequest(url: RequestInfo | URL, options?: RequestInit) {
    expect(url).toBe(keysPath + "/admin_off/reissue");
    expect(options).toEqual({ method: "POST" });
    return post();
  }
});

it.each(["disconnected","server_changed","no_link","atom_person_off","person_off","duplicate","not_admin_off","unavailable","unknown","403","network"])("explains %s without clearing the stop", async reason => {
  await withKeys(async url => {
    if (url === keysPath) return Response.json(rows.slice(-1));
    if (reason === "network") throw Error();
    return reason === "403" ? new Response(null,{status:403}) : Response.json({reason},{status:409});
  }, async section => {
    await act(async () => section.querySelector("button")!.click());
    expect(section.textContent).toContain(personal + "state.admin_off");
    expect(section.textContent).toContain(personal + "error." + (["unknown","403","network"].includes(reason) ? "unavailable" : reason));
  });
});

it.each(["disabled","disconnected","server_changed","unavailable"])("retains stopped keys when %s", async state => {
  await withKeys(async () => Response.json(rows.slice(-1)), async section => {
    expect(section.textContent).toContain(personal + "state.admin_off");
    expect(section.textContent).toContain(personal + "hint." + state);
    expect(section.querySelector("button")!.disabled).toBe(true);
  }, state);
});

it("retries a failed list independently", async () => {
  let failed = false;
  await withKeys(async () => failed ? Response.json([]) : (failed = true, new Response(null,{status:500})), async section => {
    expect(section.textContent).toContain(personal + "failed");
    await act(async () => section.querySelector("button")!.click());
    expect(section.textContent).toContain(personal + "empty");
  });
});

it.each(["success", "atom_person_off", "not_admin_off", "failed reload"])(
  "keeps focus in Personal keys through %s",
  async outcome => {
    let finishPost!: (response: Response) => void;
    let finishList!: (response: Response) => void;
    let reads = 0;
    let posts = 0;
    await withKeys(async url => {
      if (url === keysPath) {
        if (++reads === 1) return Response.json(rows.slice(-1));
        return new Promise<Response>(resolve => { finishList = resolve; });
      }
      posts++;
      return new Promise<Response>(resolve => { finishPost = resolve; });
    }, async section => {
      const make = section.querySelector("button")!;
      make.focus();
      await act(async () => make.click());
      expect(document.activeElement).toBe(make);
      expect(make.getAttribute("aria-disabled")).toBe("true");
      await act(async () => make.click());
      expect(posts).toBe(1);
      const refused = outcome === "atom_person_off" || outcome === "not_admin_off";
      await act(async () => finishPost(refused
        ? Response.json({ reason: outcome }, { status: 409 })
        : Response.json({ result: true })));
      if (refused) {
        expect(document.activeElement).toBe(make);
        if (outcome === "atom_person_off") return;
        const retry = section.querySelector<HTMLButtonElement>('[role="alert"] button')!;
        retry.focus();
        await act(async () => retry.click());
      }
      expect(document.activeElement).toBe(section);
      await act(async () => finishList(outcome === "failed reload"
        ? new Response(null, { status: 500 })
        : Response.json(outcome === "success" ? rows.slice(0, 1) : rows.slice(-1))));
      expect(document.activeElement).toBe(outcome === "not_admin_off" ? section.querySelector("button") : section);
      if (outcome === "failed reload") {
        const retry = section.querySelector("button")!;
        retry.focus();
        await act(async () => retry.click());
        expect(document.activeElement).toBe(section);
        await act(async () => finishList(Response.json(rows.slice(-1))));
        expect(document.activeElement).toBe(section.querySelector("button"));
      }
    });
  },
);
