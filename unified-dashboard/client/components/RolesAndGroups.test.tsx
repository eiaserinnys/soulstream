/** @vitest-environment jsdom */
import { act, useState } from "react";
import { expect, it, vi } from "vitest";
import { BackendRules } from "./BackendRules";
import type { Rule } from "./backend-rules";
import { RolesAndGroups, type Catalog } from "./RolesAndGroups";
import { visibleConfigTabs } from "./config/configTabs";
import { createDomView, enableReactAct, typeInto } from "../tests/dom_test_helpers";

enableReactAct();
function withAccounts(save:typeof fetch):typeof fetch {
  return async (url,init)=>String(url)==="/api/agent-teams"?Response.json({teams:[]}):String(url)==="/api/usage/summary"?Response.json({nodes:[]}):String(url)==="/api/claude-auth/central/accounts"?Response.json({accounts:[]}):save(url,init);
}

it("offers Deny for a folder and excludes it from All folders", async () => {
  const { container, root } = createDomView();
  try {
    await act(async () => root.render(
      <RolesAndGroups
        catalog={{ roles: [], groups: [], assignments: [] }}
        folders={[{ id: "b", name: "Folder B" }]}
        users={[]}
        request={fetch}
        reload={async () => {}}
      />,
    ));
    const rootSelect = container.querySelector<HTMLButtonElement>(
      '[aria-label="모든 폴더와 폴더에 속하지 않은 세션"]',
    )!;
    const folderSelect = container.querySelector<HTMLButtonElement>('[aria-label="Folder B"]')!;
    const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    await act(async () => rootSelect.click());
    expect(options().length).toBe(6);
    expect(options().some((option) => option.textContent === "거부")).toBe(false);
    await act(async () => rootSelect.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Escape", bubbles: true,
    })));
    await act(async () => folderSelect.click());
    const deny = options().find((option) => option.textContent === "거부");
    expect(deny).toBeDefined();
    await act(async () => {
      const down = new MouseEvent("pointerdown", { bubbles: true });
      Object.defineProperty(down, "pointerType", { value: "touch" });
      deny!.dispatchEvent(down);
      deny!.click();
    });
    expect(folderSelect.textContent).toContain("거부");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("shows affected people and requires an explicit Save anyway", async () => {
  const { container, root } = createDomView();
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({
      contradictions: [{
        key: "deny", kind: "deny", person: { email: "member@example.test" },
        roleName: "Developers", winnerRoleName: "Payroll", folderName: "Agents",
        winnerFolderName: "Payroll", entry: { level: "edit" },
      }],
    }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ id: "role" }));
  const reload = vi.fn(async () => {});
  try {
    await act(async () => root.render(
      <RolesAndGroups
        catalog={{ roles: [{ id: "role", name: "Developers", entries: [], backendEntries: [] }], groups: [], assignments: [] }}
        folders={[]}
        users={[]}
        request={withAccounts(request)}
        reload={reload}
      />,
    ));
    const selector = container.querySelector<HTMLButtonElement>('button[role="combobox"]')!;
    await act(async () => selector.click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find(item => item.textContent === "Developers")!;
    await act(async () => {
      const down = new MouseEvent("pointerdown", { bubbles: true });
      Object.defineProperty(down, "pointerType", { value: "touch" });
      option.dispatchEvent(down);
      option.click();
    });
    const button = (label: string) => [...document.querySelectorAll("button")].find(item => item.textContent === label)!;
    await act(async () => button("역할 저장").click());
    expect(request).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("member@example.test");
    expect(button("수정")).toBeDefined();
    await act(async () => button("그래도 저장").click());
    expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).toMatchObject({ confirmContradictions: true, replaceAgentEntries:true, replaceBackendEntries:true });
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("shows the Contradictions settings tab only to Admins", () => {
  expect(visibleConfigTabs(false, key => key).some(tab => tab.id === "contradictions")).toBe(false);
  expect(visibleConfigTabs(true, key => key)).toContainEqual(expect.objectContaining({
    id: "contradictions", group: "records", adminOnly: true,
  }));
});

it("adds an agent member and saves entries at all three profile scopes", async () => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  const { container, root } = createDomView();
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: "role" }));
  const choose = async (button: HTMLButtonElement, option: string, offerDeny?: boolean) => {
    await act(async () => button.click());
    const popup = document.getElementById(button.getAttribute("aria-controls")!)!;
    const options = [...popup.querySelectorAll<HTMLElement>('[role="option"]')];
    if (offerDeny !== undefined) expect(options.some(item => item.textContent === "거부")).toBe(offerDeny);
    const item = options.find(candidate => candidate.textContent === option)!;
    expect(item).toBeDefined();
    await act(async () => {
      const down = new MouseEvent("pointerdown", { bubbles: true });
      Object.defineProperty(down, "pointerType", { value: "touch" });
      item.dispatchEvent(down);
      item.click();
    });
  };
  try {
    await act(async () => root.render(
      <RolesAndGroups catalog={{
        roles: [{ id: "role", name: "Operators", entries: [], backendEntries: [] }], groups: [], assignments: [],
        agents: [{ id: "principal", agentId: "worker", name: "Worker", categoryId: "category" }],
        categories: [{ id: "category", name: "Internal", parentId: null }],
      }} folders={[]} users={[]} request={withAccounts(request)} reload={async () => {}} />,
    ));
    const combo = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    await choose(container.querySelector<HTMLButtonElement>('button[role="combobox"]')!, "Operators");
    await act(async () => container.querySelector<HTMLButtonElement>('[role="checkbox"]')!.click());
    const category = combo("분류: Internal");
    const profile = combo("프로필: Worker");
    await choose(combo("모든 에이전트 프로필"), "보기", false);
    await choose(category, "거부", true);
    await choose(profile, "거부", true);
    const save = [...container.querySelectorAll("button")].find(button => button.textContent === "역할 저장")!;
    await act(async () => save.click());
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toMatchObject({
      agentPrincipalIds: ["principal"],
      entries: [
        { kind: "agent_profile_root", level: "view" },
        { kind: "agent_category", categoryId: "category", effect: "deny" },
        { kind: "agent_profile", agentProfileId: "worker", effect: "deny" },
      ],
    });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    container.remove();
  }
});

it("only removes built-in Admin access after an explicit action on the selected agent", async () => {
  const { container, root } = createDomView();
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ success: true }));
  const reload = vi.fn(async () => {});
  try {
    await act(async () => root.render(
      <RolesAndGroups catalog={{ roles: [], groups: [], assignments: [],
        agents: [{ id: "principal", agentId: "worker", name: "Worker", categoryId: null, builtInAdmin: true }],
      }} folders={[]} users={[]} request={withAccounts(request)} reload={reload} />,
    ));
    const picker = container.querySelector<HTMLButtonElement>('[aria-label="내장 관리자 권한이 있는 에이전트"]')!;
    await act(async () => picker.click());
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent === "Worker")!;
    await act(async () => {
      const down = new MouseEvent("pointerdown", { bubbles: true });
      Object.defineProperty(down, "pointerType", { value: "touch" });
      option.dispatchEvent(down);
      option.click();
    });
    expect(request).not.toHaveBeenCalled();
    const remove = [...container.querySelectorAll("button")].find(button => button.textContent === "내장 관리자 권한 제거")!;
    await act(async () => remove.click());
    const [path, init] = request.mock.calls[0]!;
    expect(path).toBe("/api/admin/role-assignments");
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toEqual({
      principalKind: "agent_profile", principalId: "principal", removeBuiltInAdmin: true,
    });
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});


/** The role picker's popup never closes in jsdom and keeps focus, so focus tests render the rules alone. */
function RulesOnly({ saved, request }: { saved: Rule[]; request: typeof fetch }) {
  const [rules, change] = useState(saved);
  return <BackendRules rules={rules} change={change} request={request} fresh={false} codexError="" />;
}

async function editor(
  backendEntries: Rule[] | undefined,
  entries: Catalog["roles"][number]["entries"] = [],
  fail: boolean | "central" | "usage" | "codex" = false,
  refuse = false,
  hold?: Promise<void>,
  rulesOnly = false,
) {
  const source = { fail };
  vi.stubGlobal("PointerEvent", MouseEvent);
  const view = createDomView();
  const saves: Array<{ entries: unknown[]; replaceAgentEntries: boolean; replaceBackendEntries: boolean }> = [];
  const request: typeof fetch = async (url, init) => {
    if (init?.method === "POST") {
      saves.push(JSON.parse(String(init.body)));
      return refuse
        ? Response.json({ code: "codex_identity_unavailable", detail: "Identity unavailable" }, { status: 409 })
        : Response.json({ id: "role" });
    }
    await hold;
    const { fail } = source;
    const isCentral = String(url).includes("central");
    if (fail === true || fail === (isCentral ? "central" : "usage"))
      return Response.json({}, { status: 503 });
    if (isCentral) return Response.json({ accounts: [{ id: "A", email: "a@test" }] });
    return Response.json({
      nodes: ["Studio", "Work"].map((nodeId) => ({
        nodeId,
        providers: {
          claude: {
            accounts: [
              { id: "a", email: "a@test" },
              { id: "b", email: "b@test" },
            ],
          },
          codex: { status: fail === "codex" ? "error" : "auto" },
          antigravity: { status: "auto" },
        },
      })),
    });
  };
  const explain = vi.fn();
  await act(async () =>
    view.root.render(
      rulesOnly ? <RulesOnly saved={backendEntries ?? []} request={request} /> : <RolesAndGroups
        request={request}
        catalog={{
          roles: [{ id: "role", name: "Operators", entries, backendEntries }],
          groups: [],
          assignments: [],
        }}
        folders={[{ id: "f", name: "Folder" }]}
        users={[]}
        reload={async () => {}}
        onOpenAccessExplain={explain}
      />,
    ),
  );
  const find = (s: string) => view.container.querySelector<HTMLElement>(s)!;
  const row = (name: string) => find('[aria-label="' + name + '"]');
  const click = async (el: HTMLElement) => act(async () => el.click());
  const button = (name: string, parent: ParentNode = view.container) =>
    [...parent.querySelectorAll("button")].find((b) => b.textContent === name)!;
  const choose = async (el: HTMLElement, name: string) => {
    await click(el);
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (o) => o.textContent === name,
    )!;
    await act(async () => {
      const down = new MouseEvent("pointerdown", { bubbles: true });
      Object.defineProperty(down, "pointerType", { value: "touch" });
      option.dispatchEvent(down);
      option.click();
    });
  };
  const check = (name: string, i = 0) => row(name).querySelectorAll<HTMLElement>('[role="checkbox"]')[i]!;
  return {
    view,
    source,
    press: async (el: HTMLElement) => {
      el.focus();
      expect(document.activeElement).toBe(el);
      await click(el);
    },
    saves,
    find,
    row,
    check,
    click,
    button,
    choose,
    explain,
    select: () => choose(find('button[role="combobox"]'), "Operators"),
    save: () => click(button("역할 저장")),
    close: async () => {
      await act(async () => view.root.unmount());
      view.container.remove();
      vi.unstubAllGlobals();
    },
  };
}

it("starts empty, restores individual choices under Use all and saves both flags on creation", async () => {
  const e = await editor([]);
  try {
    const { click, check, find, row } = e;
    expect(find('[data-testid="backend-rules"]').textContent).toContain("직접 또는 그룹");
    expect(find('[data-testid="backend-rules"] [aria-checked="true"]')).toBeNull();
    expect(row("모든 백엔드").textContent).not.toContain("거부");
    expect(row("a@test").textContent).toContain("Studio · Work");
    expect(e.view.container.querySelectorAll('[aria-label="a@test"]')).toHaveLength(1);
    await typeInto(find('input[aria-label="이름"]') as HTMLInputElement, "Test");
    await click(check("a@test"));
    await click(check("Claude", 1));
    expect(check("b@test").getAttribute("aria-checked")).toBe("true");
    expect(check("b@test").hasAttribute("data-disabled")).toBe(true);
    await click(check("Claude", 1));
    expect(check("b@test").getAttribute("aria-checked")).toBe("false");
    expect(check("a@test").getAttribute("aria-checked")).toBe("true");
    await click(check("b@test"));
    await click(check("Claude"));
    await click(check("모든 백엔드", 1));
    expect(check("Codex", 1).hasAttribute("data-disabled")).toBe(true);
    expect(check("Codex").getAttribute("aria-checked")).toBe("false");
    await click(check("모든 백엔드"));
    await e.save();
    expect(e.saves[0]).toMatchObject({
      replaceAgentEntries: true,
      replaceBackendEntries: true,
      entries: [
        { accountKey: "A", level: "use" },
        { accountKey: "b", level: "use" },
        { backendId: "claude", level: "manage" },
        { kind: "backend_root", level: "use" },
        { kind: "backend_root", level: "manage" },
      ],
    });
    await click(find('[data-testid="backend-rules"] > button'));
    expect(e.explain).toHaveBeenCalled();
  } finally {
    await e.close();
  }
});

const savedRules: Rule[] = [
  { kind: "backend", backendId: "claude", level: "use", effect: "allow" },
  {
    kind: "backend_account",
    backendId: "claude",
    accountKey: "old",
    accountLabel: "Old",
    level: "use",
    effect: "deny",
  },
];

it.each([false, true])("keeps disconnected Deny until removed, even with failed lists (%s)", async (fail) => {
  const e = await editor(savedRules, [{ folderId: "f", level: "view" }], fail);
  try {
    await e.select();
    expect(e.row("Old").textContent!.includes("연결되지 않음")).toBe(!fail);
    if (fail) expect(e.find('[role="alert"]').textContent).toContain("다시 불러오기");
    await e.choose(e.row("Folder"), "상속");
    await e.save();
    expect(e.saves[0]).toEqual({
      id: "role",
      name: "Operators",
      agentPrincipalIds: [],
      entries: savedRules,
      replaceAgentEntries: true,
      replaceBackendEntries: true,
      confirmContradictions: false,
    });
    await e.click(e.button("삭제", e.row("Old")));
    await e.save();
    expect(e.saves[1].entries).toEqual(savedRules.slice(0, 1));
  } finally {
    await e.close();
  }
});

it("allows all except one in two clicks and independently changes account setup", async () => {
  const entries = [
    { folderId: "f", level: "view" },
    { kind: "agent_profile_root" as const, level: "use" },
  ];
  const e = await editor([], entries);
  try {
    await e.select();
    await e.click(e.check("Claude", 1));
    await e.click(e.button("거부", e.row("a@test")));
    await e.click(e.button("규칙 ▾", e.row("a@test")));
    const setup = e.row("a@test").querySelector<HTMLElement>('[aria-label="설정"]')!;
    await e.click(e.button("허용", setup));
    await e.save();
    expect(e.saves[0].entries).toMatchObject([
      ...entries,
      savedRules[0],
      { effect: "deny", level: "use", accountKey: "A" },
      { effect: "allow", level: "manage", accountKey: "A" },
    ]);
    await e.click(e.button("거부", setup));
    await e.save();
    expect(e.saves[1].entries.at(-1)).toMatchObject({ effect: "deny", level: "manage" });
  } finally {
    await e.close();
  }
});

it("restores backend Denies, locks descendants and removes both actions", async () => {
  const rules: Rule[] = ["use", "manage"].map((level) => ({
    kind: "backend",
    backendId: "claude",
    level: level as Rule["level"],
    effect: "deny",
  }));
  const e = await editor(rules);
  try {
    await e.select();
    expect(e.check("a@test").hasAttribute("data-disabled")).toBe(true);
    await e.save();
    expect(e.saves[0].entries).toEqual(rules);
    for (let index = 0; index < rules.length; index++) await e.click(e.button("삭제", e.row("Claude")));
    await e.save();
    expect(e.saves[1].entries).toEqual([]);
  } finally {
    await e.close();
  }
});

it("allows a single Codex account and keeps edits after identity refusal", async () => {
  const e = await editor([], [], false, true);
  try {
    await e.select();
    const name = "Codex · Studio";
    expect(e.check(name).hasAttribute("data-disabled")).toBe(false);
    await e.click(e.button("규칙 ▾", e.row(name)));
    const allows = [...e.row(name).querySelectorAll("button")].filter((b) => b.textContent === "허용");
    expect(allows).toHaveLength(2);
    expect(allows.every((b) => !b.disabled)).toBe(true);
    for (const [i, button] of allows.entries()) {
      await e.click(button);
      expect(button.getAttribute("aria-pressed")).toBe("true");
      expect(allows[1 - i]!.getAttribute("aria-pressed")).toBe("false");
      await e.click(e.button("상속", button.parentElement!));
      expect(button.getAttribute("aria-pressed")).toBe("false");
    }
    await e.click(e.check("b@test"));
    await e.click(e.button("거부", e.row(name)));
    await e.save();
    expect(e.saves[0].entries).toMatchObject([{ accountKey: "b" }, { accountKey: "node:Studio", effect: "deny" }]);
    expect(e.row(name).textContent).toContain("Identity unavailable");
    expect(e.check("b@test").getAttribute("aria-checked")).toBe("true");
  } finally {
    await e.close();
  }
});

it("keeps live nodes when central fails and saves backend Deny from the menu", async () => {
  const e = await editor([], [], "central");
  try {
    await e.select();
    expect(e.row("a@test").textContent).toContain("Work");
    expect(e.find('[role="alert"]').textContent).toContain("다시 불러오기");
    for (const caption of ["사용 거부", "설정 거부"]) {
      const trigger = e.row("Claude").querySelector<HTMLElement>('[data-slot="menu-trigger"]')!;
      await act(async () => {
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });
      const option = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent === caption,
      )!;
      await e.click(option);
    }
    await e.save();
    expect(e.saves[0].entries).toMatchObject([
      { backendId: "claude", level: "use", effect: "deny" },
      { backendId: "claude", level: "manage", effect: "deny" },
    ]);
  } finally {
    await e.close();
  }
});

it("reads both actions across all scopes and preserves them on edit", async () => {
  const rules: Rule[] = [];
  for (const level of ["use", "manage"] as const) {
    rules.push({ kind: "backend_root", effect: "allow", level });
    for (const backendId of ["claude", "codex", "antigravity"] as const)
      rules.push({ kind: "backend", backendId, effect: "allow", level });
    for (const accountKey of ["a", "b"])
      rules.push({
        kind: "backend_account",
        backendId: "claude",
        accountKey,
        effect: accountKey === "b" ? "deny" : "allow",
        level,
      });
  }
  const e = await editor(rules);
  try {
    await e.select();
    for (const name of ["모든 백엔드", "Claude", "Codex", "Antigravity"])
      for (const i of [0, 1]) expect(e.check(name, i).getAttribute("aria-checked")).toBe("true");
    expect(e.check("a@test").getAttribute("aria-checked")).toBe("true");
    expect(e.row("b@test").textContent).toContain("설정 거부");
    await e.save();
    expect(e.saves[0].entries).toEqual(rules);
    await e.click(e.button("삭제", e.row("b@test")));
    await e.click(e.button("삭제", e.row("b@test")));
    await e.save();
    expect(e.saves[1].entries).toEqual(rules.filter((r) => r.effect !== "deny"));
  } finally {
    await e.close();
  }
});

it("blocks saving when the selected role lacks its own rules", async () => {
  const e = await editor(undefined);
  try {
    await e.select();
    expect(e.button("역할 저장").disabled).toBe(true);
    expect(e.find('[role="alert"]').textContent).toContain("역할 규칙");
  } finally {
    await e.close();
  }
});

const account = (backendId: "claude" | "codex", accountKey: string, accountLabel: string): Rule => ({
  kind: "backend_account",
  backendId,
  accountKey,
  accountLabel,
  level: "use",
  effect: "allow",
});
const connected = [account("claude", "saved", "Saved Claude"), account("codex", "node:Saved", "Saved Codex")];

it("never says Not connected while the account list loads", async () => {
  let release = () => {};
  const hold = new Promise<void>((resolve) => (release = resolve));
  const e = await editor(connected, [], false, false, hold, true);
  try {
    for (const name of ["Saved Claude", "Saved Codex"]) {
      expect(e.row(name).textContent).not.toContain("연결되지 않음");
      expect(e.button("거부", e.row(name))).toBeDefined();
    }
    e.button("거부", e.row("Saved Claude")).focus();
    await act(async () => release());
    expect(e.row("Saved Claude").textContent).toContain("연결되지 않음");
    expect(e.row("Saved Codex").textContent).toContain("연결되지 않음");
    expect(e.button("거부", e.row("Saved Claude"))).toBeUndefined();
    expect(e.row("Saved Claude").contains(document.activeElement)).toBe(true);
  } finally {
    await e.close();
  }
});

it.each([
  [true, false, false],
  ["central", false, true],
  ["usage", false, false],
  ["codex", true, false],
] as const)("says Not connected only for a backend whose list loaded (%s)", async (fail, claude, codex) => {
  const e = await editor(connected, [], fail);
  try {
    await e.select();
    for (const [name, known] of [["Saved Claude", claude], ["Saved Codex", codex]] as const) {
      expect(e.row(name).textContent!.includes("연결되지 않음")).toBe(known);
      expect(!!e.button("거부", e.row(name))).toBe(!known);
    }
    await e.click(e.button("거부", e.row(claude ? "Saved Codex" : "Saved Claude")));
    await e.save();
    expect(e.saves[0].entries.at(-1)).toMatchObject({ effect: "deny" });
  } finally {
    await e.close();
  }
});

it("keeps focus in the row after Deny and Remove, and nearby when the row goes", async () => {
  const e = await editor(savedRules, [], false, false, undefined, true);
  try {
    const row = e.row("a@test");
    await e.press(e.button("거부", row));
    expect(document.activeElement).toBe(e.button("규칙 ▾", row));
    await e.press(e.button("삭제", row));
    expect(document.activeElement).toBe(e.button("거부", row));
    await e.press(e.button("삭제", e.row("Old")));
    expect(e.row("Old")).toBeNull();
    expect(document.activeElement).toBe(e.button("거부", e.row("b@test")));
  } finally {
    await e.close();
  }
});

it("keeps focus in the backend block after removing its Deny", async () => {
  const e = await editor([{ kind: "backend", backendId: "antigravity", level: "use", effect: "deny" }], [], false, false, undefined, true);
  try {
    await e.press(e.button("삭제", e.row("Antigravity")));
    expect(document.activeElement).toBe(e.row("Antigravity").querySelector('[data-slot="menu-trigger"]'));
  } finally {
    await e.close();
  }
});

it.each([true, false])("keeps focus in the section after Retry (still failing %s)", async (still) => {
  const e = await editor(savedRules, [], true, false, undefined, true);
  try {
    e.source.fail = still;
    await e.press(e.button("다시 불러오기"));
    expect(!!e.button("다시 불러오기")).toBe(still);
    expect(document.activeElement).toBe(e.find('[data-testid="backend-rules"] h4'));
  } finally {
    await e.close();
  }
});

it.each([true, false])("doesn't warn about missing rules while a new role reloads (role arrives %s)", async (arrives) => {
  const { container, root } = createDomView();
  let finish = () => {};
  const loaded = new Promise<void>((resolve) => (finish = resolve));
  const request = withAccounts(async () => Response.json({ id: "new" }));
  function Page() {
    const [roles, setRoles] = useState<Catalog["roles"]>([]);
    const reload = async () => {
      await loaded;
      if (arrives) setRoles([{ id: "new", name: "Test", entries: [], backendEntries: [] }]);
    };
    return (
      <RolesAndGroups catalog={{ roles, groups: [], assignments: [] }} folders={[]} users={[]} request={request} reload={reload} />
    );
  }
  const button = () => [...container.querySelectorAll("button")].find((b) => b.textContent === "역할 저장")!;
  try {
    await act(async () => root.render(<Page />));
    await typeInto(container.querySelector<HTMLInputElement>('input[aria-label="이름"]')!, "Test");
    await act(async () => button().click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(button().disabled).toBe(true);
    await act(async () => finish());
    // A role that is still absent after the reload keeps the warning and blocks saving.
    expect(!!container.querySelector('[role="alert"]')).toBe(!arrives);
    expect(button().disabled).toBe(!arrives);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([
  ["use", "different", "삭제"],
  ["use", "different", "거부"],
  ["manage", "unknown", "거부"],
] as const)("refreshes a re-allowed %s grant after %s and %s", async (level, identityState, action) => {
  const e = await editor([{ kind: "backend_account", backendId: "codex", accountKey: "node:Studio",
    level, effect: "allow", identityState }]);
  try {
    await e.select();
    const row = e.row("Codex · Studio");
    await e.click(e.button("규칙 ▾", row));
    const allow = [...row.querySelectorAll("button")].filter(b => b.textContent === "허용")[level === "use" ? 0 : 1]!;
    await e.click(e.button(action, action === "삭제" ? row : allow.parentElement!));
    await e.click(allow);
    await e.save();
    expect(e.saves[0].entries).toMatchObject([{ accountKey: "node:Studio", level, effect: "allow", updateIdentity: true }]);
  } finally { await e.close(); }
});

it("updates only the different login, removes unknown and leaves current unchanged", async () => {
  const rule = (node: string, level: Rule["level"], identityState: Rule["identityState"]): Rule =>
    ({ kind: "backend_account", backendId: "codex", accountKey: "node:" + node, level, identityState, effect: "allow" });
  const current = rule("Work", "use", "current");
  const changed = rule("Studio", "use", "different");
  const e = await editor([changed, current, rule("Studio", "manage", "unknown")]);
  try {
    await e.select();
    const studio = e.row("Codex · Studio");
    expect(studio.textContent).toContain("다른 계정에 부여한 권한");
    expect(studio.textContent).toContain("계정을 읽을 수 없음");
    expect(e.row("Codex · Work").textContent).not.toContain("비활성");
    await e.click(e.button("현재 계정으로 갱신", studio));
    await e.click(e.button("삭제", studio));
    await e.save();
    expect(e.saves[0].entries).toEqual([{ ...changed, updateIdentity: true }, current]);
  } finally { await e.close(); }
});

it("places a keyed identity refusal on only the affected computer", async () => {
  const { root, container } = createDomView();
  const rules: Rule[] = ["Studio", "Work"].map(node => ({ kind:"backend_account", backendId:"codex",
    accountKey:"node:" + node, level:"use", effect:"allow" }));
  const request: typeof fetch = async url => String(url).includes("summary")
    ? Response.json({nodes:["Studio","Work"].map(nodeId => ({nodeId,providers:{codex:{status:"auto"}}}))})
    : Response.json({accounts:[]});
  try {
    await act(async () => root.render(<BackendRules request={request} change={vi.fn()} fresh={false}
      rules={rules} codexError="Sign in first" codexErrorKey="node:Work" />));
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(container.querySelector('[data-rule-row="codex:node:work"] [role="alert"]')?.textContent).toBe("Sign in first");
  } finally { await act(async () => root.unmount()); container.remove(); }
});

it.each(["use", "manage"] as const)("keeps focus in the Codex row after updating %s", async level => {
  const e = await editor([{
    kind: "backend_account", backendId: "codex", accountKey: "node:Studio",
    level, effect: "allow", identityState: "different",
  }], [], false, false, undefined, true);
  try {
    const row = e.row("Codex · Studio");
    await e.press(e.button("현재 계정으로 갱신", row));
    expect(row.textContent).not.toContain("현재 계정으로 갱신");
    expect(row.contains(document.activeElement)).toBe(true);
  } finally {
    await e.close();
  }
});

it("shows the installation warning and saves only the selected Settings pages", async () => {
  const view = createDomView();
  vi.stubGlobal("PointerEvent", MouseEvent);
  const save = vi.fn<typeof fetch>(async () => Response.json({ id: "role" }));
  try {
    await act(async () => view.root.render(
      <RolesAndGroups catalog={{
        settingsPages: ["audit_log", "contradictions"], roles: [], groups: [], assignments: [],
      }} folders={[]} users={[]} request={withAccounts(save)} reload={async () => {}} />,
    ));
    const section = [...view.container.querySelectorAll("fieldset")].find(el => el.querySelector("legend")?.textContent === "설정 페이지")!;
    expect(section.textContent).toContain("설치 전체");
    expect(section.textContent).toContain("감사 로그");
    const boxes = section.querySelectorAll<HTMLElement>('[role="checkbox"]');
    expect(boxes).toHaveLength(2);
    await act(async () => boxes[0]!.click());
    await act(async () => boxes[1]!.click());
    await act(async () => boxes[1]!.click());
    await typeInto(view.container.querySelector<HTMLInputElement>('input[aria-label="이름"]')!, "Readers");
    await act(async () => [...view.container.querySelectorAll("button")].find(el => el.textContent === "역할 저장")!.click());
    expect(JSON.parse(String(save.mock.calls[0]?.[1]?.body))).toMatchObject({
      replaceSettingsEntries: true,
      entries: [{ kind: "settings_tab", settingsId: "audit_log", level: "view", effect: "allow" }],
    });
  } finally {
    await act(async () => view.root.unmount());
    view.container.remove();
    vi.unstubAllGlobals();
  }
});

it.each([true, false])("saves team access separately only when loaded and changed (loaded %s)", async loaded => {
  const view = createDomView();
  vi.stubGlobal("PointerEvent", MouseEvent);
  const writes: unknown[] = [];
  const request: typeof fetch = async (url, init) => {
    if (String(url) === "/api/agent-teams") return loaded
      ? Response.json({ teams: [{ id: "team", name: "Studio", ownerUserId: null }, { id: "other", name: "Studio", ownerUserId: "u" }] })
      : Response.json({}, { status: 503 });
    if (!init?.body) return Response.json({ nodes: [], accounts: [] });
    writes.push(JSON.parse(String(init.body)));
    return Response.json({ id: "new" });
  };
  try {
    await act(async () => view.root.render(<RolesAndGroups catalog={{ roles: [], groups: [], assignments: [] }}
      folders={[]} users={[{ id: "u", email: "owner@example.org" }]} request={request} reload={async () => {}} />));
    if (loaded) {
      expect(view.container.textContent).toContain("Studio · owner@example.org");
      await act(async () => view.container.querySelector<HTMLElement>('[aria-label="Studio · 공유 팀"]')!.click());
      const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent === "사용")!;
      await act(async () => {
        const down = new MouseEvent("pointerdown", { bubbles: true });
        Object.defineProperty(down, "pointerType", { value: "touch" });
        option.dispatchEvent(down);
        option.click();
      });
    } else expect(view.container.textContent).toContain("팀을 불러오지 못했습니다");
    await typeInto(view.container.querySelector<HTMLInputElement>('input[aria-label="이름"]')!, "Readers");
    await act(async () => [...view.container.querySelectorAll("button")].find(el => el.textContent === "역할 저장")!.click());
    expect(writes).toHaveLength(loaded ? 2 : 1);
    expect(writes[0]).not.toHaveProperty("replaceTeamEntries");
    expect(writes[0]).not.toHaveProperty("teamEntries");
    if (loaded) expect(writes[1]).toEqual({
      id: "new", name: "Readers", entries: [], replaceTeamEntries: true,
      teamEntries: [{ agentTeamId: "team", effect: "allow", level: "use" }],
    });
  } finally {
    await act(async () => view.root.unmount());
    view.container.remove();
    vi.unstubAllGlobals();
  }
});
