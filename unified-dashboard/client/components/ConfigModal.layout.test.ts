/**
 * @vitest-environment jsdom
 */

import { createElement } from "react";
import { flushSync } from "react-dom";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dirtyState = vi.hoisted(() => ({ value: false, isAdmin: true }));

const settingsPayload = vi.hoisted(() => ({
  categories: [
    {
      name: "general",
      label: "General Settings",
      fields: [
        {
          key: "general.verbose_logging",
          field_name: "verbose_logging",
          label: "Verbose logging for dashboard diagnostics",
          description: "Long descriptions must not compress the input control into an unusable column.",
          value: false,
          value_type: "bool",
          sensitive: false,
          hot_reloadable: true,
          read_only: false,
        },
        {
          key: "general.site_name",
          field_name: "site_name",
          label: "Site name",
          description: "Shown above the dashboard.",
          value: "Soulstream",
          value_type: "str",
          sensitive: false,
          hot_reloadable: true,
          read_only: false,
        },
      ],
    },
    {
      name: "runtime",
      label: "Runtime",
      fields: [],
    },
  ],
}));

vi.mock("@seosoyoung/soul-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@seosoyoung/soul-ui")>();
  return {
    ...actual,
    useAuth: () => ({
      isLoading: false,
      authEnabled: true,
      devModeEnabled: false,
      isAuthenticated: true,
      user: {
        email: "admin@example.com",
        name: "Admin",
        isAdmin: dirtyState.isAdmin,
      },
      refreshAuthStatus: vi.fn(),
      logout: vi.fn(),
      devLogin: vi.fn(),
    }),
  };
});

vi.mock("../hooks/useConfigSettings", () => ({
  useConfigSettings: () => ({
    categories: settingsPayload.categories,
    formData: { "general.verbose_logging": "false" },
    loading: false,
    saving: false,
    error: null,
    result: null,
    changedKeys: dirtyState.value ? ["general.verbose_logging"] : [],
    hasChanges: dirtyState.value,
    updateField: vi.fn(),
    save: vi.fn(),
  }),
}));

import { ConfigModal } from "./ConfigModal";
import { CONFIG_TABS } from "./config/configTabs";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { createDomView } from "../tests/dom_test_helpers";

function renderModal() {
  const { container, root } = createDomView();
  const onOpenChange = vi.fn();

  flushSync(() => {
    root.render(createElement(ConfigModal, {
      open: true,
      onOpenChange,
    }));
  });

  return { container, root, onOpenChange };
}

function clickConfigTab(label: string) {
  const tab = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[data-testid="config-category-nav"] button'))
    .find((button) => button.textContent === label);
  expect(tab).not.toBeUndefined();
  flushSync(() => {
    tab!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

async function settleConfigModal() {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("ConfigModal layout", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  it("places the context bundle tab between the agent tab and MCP", async () => {
    ({ container, root } = renderModal());
    await settleConfigModal();
    const names = [...document.querySelectorAll('[data-testid="config-category-nav"] button')].map(button => button.textContent);
    expect(CONFIG_TABS).toHaveLength(38);
    expect(names.indexOf('MCP')).toBeGreaterThanOrEqual(0);
    expect(names.slice(names.indexOf('에이전트'), names.indexOf('MCP') + 1)).toEqual(['에이전트', '컨텍스트 번들', 'MCP']);
  });

  it("changes Librarian and team actions in open Settings only after a confirmed save", async () => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    const fallback = fetch;
    let enabled = false;
    let refused = true;
    let reads = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/admin/multi-user") {
        if (init?.method === "PUT") {
          if (refused) return Response.json({code:"PERSON_REQUIRED"},{status:403});
          enabled = JSON.parse(String(init.body)).enabled;
        } else reads++;
        return Response.json({enabled,version:1,people:[]});
      }
      if (String(input) === "/api/persistent-sessions") {
        const model = {model_preset:"sample",reasoning_effort:null};
        const row = {session_id:"demo",display_name:"Alpha",node_id:"demo", agent_id:"demo",
          agent_name:"Demo",persistent:true,pas_kind:"extra",
          settings:{default_model:model,fallback_models:[],turn_usage_mode:"collapsed"},
          runtime:{current_model:model,pending:null}};
        return Response.json({sessions:[row,{...row,session_id:"two",display_name:"Beta",pas_kind:"team"}]});
      }
      if (String(input).endsWith("/instructions")) return Response.json({instructions:[]});
      if (String(input).endsWith("/model-presets")) return Response.json({model_presets:[]});
      if (String(input).includes("/timeline")) return Response.json({messages:[],next_cursor:null});
      return fallback(input,init);
    });
    ({container,root} = renderModal());
    const nav = () => document.querySelector('[data-testid="config-category-nav"]')?.textContent;
    const click = async (selector:string) => {
      flushSync(() => document.querySelector<HTMLElement>(selector)!.click());
      await settleConfigModal();
    };
    for (const desired of [true,false]) {
      clickConfigTab("사용자");
      await settleConfigModal();
      await click('[aria-labelledby="multi-user-label"]');
      const before = reads;
      if (refused) {
        await click('[role="alertdialog"] button:last-child');
        expect(nav()).not.toContain("사서");
        refused = false;
      }
      await click('[role="alertdialog"] button:last-child');
      expect(reads).toBe(before);
      expect(nav()?.includes("사서")).toBe(desired);
      clickConfigTab("영구 에이전트 세션");
      await settleConfigModal();
      for (const [name,label] of [["Alpha","팀 도우미로 만들기"],["Beta","개인에게 넘기기"]] as const) {
        const host = document.querySelector('[data-testid="persistent-sessions-tab"]')!;
        flushSync(() => Array.from(host.querySelectorAll("button")).find(b=>b.textContent?.includes(name))!.click());
        await settleConfigModal();
        expect(host.textContent?.includes(label)).toBe(desired);
      }
    }
  });

  it("ignores a late enabled answer after Users has confirmed turning features off", async () => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    const fallback = fetch;
    let release!: (response: Response) => void;
    const initial = new Promise<Response>(resolve => { release = resolve; });
    let reads = 0;
    let writes = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== "/api/admin/multi-user") return fallback(input, init);
      if (init?.method === "PUT") {
        writes++;
        expect(JSON.parse(String(init.body))).toEqual({enabled:false,expectedVersion:4});
        return Response.json({enabled:false,version:5,people:[]});
      }
      if (++reads === 1) return initial;
      return Response.json({enabled:true,version:4,people:[]});
    });
    ({container,root} = renderModal());
    await settleConfigModal();
    clickConfigTab("사용자");
    await settleConfigModal();
    const toggle = () => document.querySelector<HTMLElement>('[aria-labelledby="multi-user-label"]')!;
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    flushSync(() => toggle().click());
    flushSync(() => document.querySelector<HTMLElement>('[role="alertdialog"] button:last-child')!.click());
    await settleConfigModal();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    release(Response.json({enabled:true,version:3,people:[]}));
    await settleConfigModal();
    expect(document.querySelector('[data-testid="config-category-nav"]')?.textContent).not.toContain("사서");
    expect([reads,writes]).toEqual([2,1]);
  });

  it("refreshes Librarian visibility when reopening Settings", async () => {
    let enabled = false;
    vi.stubGlobal("fetch", async () => Response.json({ enabled }));
    ({ container, root } = renderModal());
    await settleConfigModal();
    const nav = () => document.querySelector('[data-testid="config-category-nav"]')?.textContent;
    expect(nav()).not.toContain("사서");
    flushSync(() => root!.render(createElement(ConfigModal, { open: false, onOpenChange: vi.fn() })));
    enabled = true;
    flushSync(() => root!.render(createElement(ConfigModal, { open: true, onOpenChange: vi.fn() })));
    await settleConfigModal();
    expect(nav()).toContain("사서");
  });

  it("hides installation settings from non-administrators", async () => {
    dirtyState.isAdmin = false;
    ({ container, root } = renderModal());
    await settleConfigModal();
    const names = [...document.querySelectorAll('[data-testid="config-category-nav"] button')].map(button => button.textContent);
    expect(names).not.toContain("설치 환경");
    expect(names).toContain("내 활동");
    expect(names).not.toContain("감사 로그");
    expect(names).not.toContain("사서");
  });

  it("keeps the outer panel from scrolling the settings columns together", async () => {
    ({ container, root } = renderModal());
    await settleConfigModal();
    const outer = document.querySelector<HTMLElement>('[data-slot="dialog-panel-scroll"]');
    expect(outer?.classList.contains("overflow-hidden")).toBe(true);
    expect(outer?.classList.contains("overflow-y-auto")).toBe(false);
  });

  beforeEach(() => {
    dirtyState.value = false;
    dirtyState.isAdmin = true;
    vi.stubGlobal("CSS", { supports: vi.fn(() => false) });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url === '/api/access-links' ? [] : url === '/api/persistent-sessions' ? { sessions: [] }
        : url === '/api/webhooks/inbound' ? []
        : url === '/api/webhooks/outbound' ? { subscriptions: [] }
        : url.includes("session-review-policy")
        ? {
            policy: {
              key: "session_review_policy",
              sourceAllowlist: ["slack", "external-llm"],
              version: 1,
              updatedAt: "2026-09-14T00:00:00.000Z",
              updatedBy: "migration:test",
            },
            conditionalRules: [{
              source: "browser",
              label: "브라우저 직접 요청",
              description: "identified browser",
              condition: "identified_user",
            }],
            sourceCatalog: [
              { source: "slack", label: "Slack", description: "Slack 요청", automatic: false },
              { source: "external-llm", label: "외부 LLM", description: "외부 요청", automatic: false },
            ],
          }
        : { users: [], folders: [], jobs: [] };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }));
  });

  afterEach(() => {
    if (root) {
      flushSync(() => {
        root?.unmount();
      });
    }
    container?.remove();
    document.body.innerHTML = "";
    root = undefined;
    container = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps the settings modal wide enough without exceeding the viewport", async () => {
    ({ container, root } = renderModal());
    await settleConfigModal();

    const popup = document.body.querySelector<HTMLElement>('[data-slot="dialog-popup"]');
    expect(popup).not.toBeNull();
    expect(popup?.className).toContain("max-w-5xl");
  });

  it("groups the settings into five sections in the administrator order without a hidden horizontal rail", async () => {
    ({ container, root } = renderModal());
    await settleConfigModal();

    const nav = document.body.querySelector<HTMLElement>('[data-testid="config-category-nav"]');
    expect(nav).not.toBeNull();
    expect(nav?.querySelectorAll("section")).toHaveLength(5);
    expect([...nav!.querySelectorAll("h3")].map(el => el.textContent)).toEqual(["개인 환경", "세션과 작업", "에이전트", "노드와 연결", "기록과 관리"]);
    expect([...nav!.querySelectorAll("section")].map(section => [...section.querySelectorAll("button")].map(button => button.textContent))).toEqual([
      ["화면과 읽기", "로그인", "외부 에이전트", "연결된 앱", "접속 링크", "웹훅", "내 활동", "알림"],
      ["영구 에이전트 세션", "영구 세션 기본 모델", "요약", "카드 실행", "반복 작업", "자동화"],
      ["에이전트 팀", "에이전트", "컨텍스트 번들", "MCP", "Atom", "스킬과 카탈로그", "모델 카탈로그"],
      ["노드", "노드 배치와 격리", "AI 연결과 사용량", "Git과 저장소", "설치 환경", "런타임 설정"],
      ["세션 통계", "사용 로그", "감사 로그", "요청 검수", "권한 충돌", "폴더 없는 페이지", "인계", "사용자", "폴더 접근 권한 확인", "파일 저장소", "General Settings", "Runtime"],
    ]);
    expect(document.body.querySelector('[data-slot="dialog-description"]')).toBeNull();
    expect(nav?.querySelector('[aria-current="page"]')?.textContent).toBe("화면과 읽기");
  });

  it("places access links after owned agents in personal settings and uses the action footer", async () => {
    ({ container, root } = renderModal());
    await settleConfigModal();
    const personal = document.querySelector('[data-testid="config-category-nav"] section')!;
    const names = [...personal.querySelectorAll('button')].map(button => button.textContent);
    expect(names.slice(0, 5)).toEqual(['화면과 읽기', '로그인', '외부 에이전트', '연결된 앱', '접속 링크']);
    clickConfigTab('접속 링크');
    await settleConfigModal();
    expect(document.body.textContent).toContain('각 항목의 버튼으로 변경을 적용합니다');
    expect(document.querySelector('[data-testid="config-save-button"]')).toBeNull();
  });

  it("places webhooks right after access links in personal settings and uses the action footer", async () => {
    ({ container, root } = renderModal());
    await settleConfigModal();
    const personal = document.querySelector('[data-testid="config-category-nav"] section')!;
    const names = [...personal.querySelectorAll('button')].map(button => button.textContent);
    expect(names.slice(0, 6)).toEqual(['화면과 읽기', '로그인', '외부 에이전트', '연결된 앱', '접속 링크', '웹훅']);
    clickConfigTab('웹훅');
    await settleConfigModal();
    expect(document.body.textContent).toContain('들어오는 웹훅');
    expect(document.body.textContent).toContain('나가는 웹훅');
    expect(document.body.textContent).toContain('각 항목의 버튼으로 변경을 적용합니다');
    expect(document.querySelector('[data-testid="config-save-button"]')).toBeNull();
  });

  it("lets config fields collapse to one column before using the two-column desktop layout", async () => {
    ({ container, root } = renderModal());
    await settleConfigModal();

    clickConfigTab("General Settings");
    await settleConfigModal();
    const rows = [...document.body.querySelectorAll<HTMLElement>('[data-testid="config-field-row"]')];
    const fieldRow = rows.find(row => !row.querySelector('[role="switch"]'));
    expect(fieldRow).not.toBeUndefined();
    expect(fieldRow?.className).toContain("grid-cols-1");
    expect(fieldRow?.className).toContain("sm:grid-cols-[minmax(0,1fr)_minmax(16rem,1.2fr)]");
    const switchRow = rows.find(row => row.querySelector('[role="switch"]'));
    expect(switchRow?.className).toContain("grid-cols-[minmax(0,1fr)_auto]");
    expect(switchRow?.className).not.toContain("sm:grid-cols-");
  });

  it("progressively reveals advanced glass controls inside appearance", async () => {
    ({ container, root } = renderModal());
    await settleConfigModal();

    clickConfigTab("화면과 읽기");
    expect(document.body.querySelector(".config-advanced")?.hasAttribute("open")).toBe(false);
    await settleConfigModal();

    expect(document.body.textContent).toContain("굴절");
    expect(document.body.textContent).toContain("색수차");
    expect(document.body.textContent).toContain("틴트");
    const saveButton = document.body.querySelector<HTMLButtonElement>('[data-testid="config-save-button"]');
    expect(saveButton).toBeNull();
  });

  it("stores the first screen immediately under the normalized device key and keeps it after reopening", async () => {
    localStorage.clear();
    ({ container, root } = renderModal());
    await settleConfigModal();

    const firstScreenTrigger = () => [...document.body.querySelectorAll<HTMLButtonElement>('button[role="combobox"]')]
      .find((element) => element.getAttribute("aria-label") === "첫 화면")!;
    const trigger = firstScreenTrigger();
    expect(trigger).not.toBeUndefined();
    expect(trigger.textContent).toContain("PAS");

    flushSync(() => trigger.click());
    const listboxId = trigger.getAttribute("aria-controls")!;
    const listbox = document.getElementById(listboxId);
    expect(listbox?.getAttribute("role")).toBe("listbox");
    const option = [...listbox!.querySelectorAll<HTMLElement>('[data-slot="select-item"]')]
      .find((element) => element.textContent?.trim() === "Constellation")!;
    expect(option).not.toBeUndefined();
    flushSync(() => option.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })));
    flushSync(() => option.click());

    expect(JSON.parse(localStorage.getItem("soulstream-pas-device:admin@example.com") ?? "null"))
      .toEqual({
        startScreen: "constellation",
        lastSessionId: null,
        showWeeklyUsage: false,
        weeklyUsageNodeSelection: null,
      });

    flushSync(() => root!.render(createElement(ConfigModal, { open: false, onOpenChange: vi.fn() })));
    flushSync(() => root!.render(createElement(ConfigModal, { open: true, onOpenChange: vi.fn() })));
    await settleConfigModal();
    expect(firstScreenTrigger().textContent).toContain("Constellation");
    expect(vi.mocked(fetch)).not.toHaveBeenCalledWith("/api/user/preferences", expect.anything());
  });

  it("opens recurring jobs from the orchestrator settings surface", async () => {
    ({ container, root } = renderModal());
    await settleConfigModal();

    clickConfigTab("반복 작업");
    await settleConfigModal();

    expect(document.body.querySelector('[data-testid="recurring-jobs-tab"]')).not.toBeNull();
    expect(document.body.textContent).toContain("새 반복 작업");
    expect(document.body.textContent).toContain("다음 5회 보기");
  });

  it("renders a five-step account chat font-size slider", async () => {
    ({ container, root } = renderModal());
    await settleConfigModal();

    clickConfigTab("화면과 읽기");
    await settleConfigModal();

    expect(document.body.textContent).toContain("채팅 글자 크기");
    expect(document.body.textContent).toContain("기본");
    expect(document.body.textContent).toContain("+4");
    const slider = document.body.querySelector<HTMLElement>('[data-testid="chat-font-size-slider"]');
    expect(slider).not.toBeNull();
    expect(slider?.getAttribute("aria-label")).toBe("채팅 글자 크기");
    const thumb = slider?.querySelector<HTMLInputElement>('input[type="range"]');
    expect(thumb?.getAttribute("aria-label")).toBe("채팅 글자 크기");
  });

  it("keeps the user table inside a horizontal scroll container", async () => {
    ({ container, root } = renderModal());
    await settleConfigModal();

    clickConfigTab("사용자");
    await settleConfigModal();

    const tableScroll = document.body.querySelector<HTMLElement>(
      '[data-testid="user-management-table-scroll"]',
    );
    expect(tableScroll).not.toBeNull();
    expect(tableScroll?.className).toContain("overflow-x-auto");
  });

  it("exposes the DB agent profile editor to administrators", async () => {
    ({ container, root } = renderModal());
    await settleConfigModal();

    clickConfigTab("에이전트");
    await settleConfigModal();

    expect(document.body.querySelector('[data-testid="agent-profile-editor"]')).not.toBeNull();
    expect(document.body.textContent).toContain("편집할 프로필을 선택하거나 새로 만드세요.");
    const saveButton = document.body.querySelector<HTMLButtonElement>('[data-testid="config-save-button"]');
    expect(saveButton).toBeNull();
  });

  it("opens the bundle editor from its own tab and leaves no bundle switch in the agent tab", async () => {
    ({ container, root } = renderModal());
    await settleConfigModal();
    const buttonNames = () => [...document.querySelectorAll(".config-detail button")].map(button => button.textContent);

    clickConfigTab("컨텍스트 번들");
    await settleConfigModal();
    expect(document.body.querySelector('[data-testid="context-bundle-editor"]')).not.toBeNull();
    expect(buttonNames()).toContain("한눈에");

    clickConfigTab("에이전트");
    await settleConfigModal();
    expect(document.body.querySelector('[data-testid="agent-profile-editor"]')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="context-bundle-editor"]')).toBeNull();
    expect(buttonNames()).not.toContain("컨텍스트 번들 편집");
    expect(buttonNames()).not.toContain("한눈에");
  });

  it("explains the identified-browser invariant separately from the editable source policy", async () => {
    ({ container, root } = renderModal());
    await settleConfigModal();

    clickConfigTab("요청 검수");
    await settleConfigModal();

    const tab = document.body.querySelector('[data-testid="session-review-policy-tab"]');
    expect(tab).not.toBeNull();
    expect(tab?.textContent).toContain("로그인한 브라우저 요청은 항상 검수합니다");
    expect(tab?.textContent).toContain("새로 만드는 세션부터 모든 노드에 적용됩니다");
    expect(tab?.textContent).toContain("외부 LLM");
    expect(tab?.textContent).toContain("external-llm");
    expect(tab?.textContent).toContain("이 설정은 검수 여부만 바꿉니다");
    expect(tab?.textContent).not.toContain("user_id");
    expect(tab?.textContent).not.toContain("ingress");
    expect(tab?.textContent).not.toContain("MCP");
    expect(tab?.textContent).not.toContain("·");
  });
  it("guards unsaved close, keeps editing, and only discards on an explicit action", async () => {
    dirtyState.value = true;
    const mounted = renderModal();
    ({ container, root } = mounted);
    await settleConfigModal();
    const click = (label: string) => {
      const target = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(el => el.textContent?.trim() === label || el.getAttribute("aria-label") === label)!;
      expect(target).toBeTruthy();
      flushSync(() => target.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    };
    click("닫기");
    await settleConfigModal();
    expect(mounted.onOpenChange).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("저장하지 않은 변경이 있습니다");
    click("계속 편집");
    expect(document.body.textContent).not.toContain("저장하지 않은 변경이 있습니다");
    expect(document.body.querySelector('[data-testid="config-save-button"]')).not.toBeNull();
    click("취소");
    click("변경 버리기");
    expect(mounted.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("preserves wallpaper on cancel/read failure, rejects non-images and permits reselect", async () => {
    const previous = useDashboardStore.getState();
    let fail!: (reason: Error) => void;
    const upload = vi.fn().mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { fail = reject; })).mockResolvedValue(undefined);
    useDashboardStore.setState({ setWallpaperCustomImage: upload });
    try {
      ({ container, root } = renderModal());
      await settleConfigModal();
      const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
      const change = async (files: File[]) => {
        Object.defineProperty(picker, "files", { configurable: true, value: files });
        flushSync(() => picker.dispatchEvent(new Event("change", { bubbles: true })));
        await settleConfigModal();
      };
      await change([]);
      expect(upload).not.toHaveBeenCalled();
      await change([new File(["invalid"], "text.txt", { type: "text/plain" })]);
      expect(upload).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("이미지 파일");
      const image = new File(["image"], "photo.png", { type: "image/png" });
      await change([image]);
      await change([image]);
      expect(upload).toHaveBeenCalledTimes(1);
      expect([...document.querySelectorAll<HTMLButtonElement>("button")].find(el => el.textContent === "처리 중...")?.disabled).toBe(true);
      fail(new Error("읽기 실패"));
      await settleConfigModal();
      expect(document.body.textContent).toContain("배경 이미지를 읽지 못했습니다");
      expect(useDashboardStore.getState().wallpaper).toEqual(previous.wallpaper);
      await change([image]);
      expect(upload).toHaveBeenCalledTimes(2);
      expect(picker.value).toBe("");
    } finally { useDashboardStore.setState({ setWallpaperCustomImage: previous.setWallpaperCustomImage }); }
  });

});
