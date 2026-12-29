/** @vitest-environment happy-dom */

import { createI18n } from "@soulstream/i18n";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { I18nextProvider } from "react-i18next";
import { expect, it } from "vitest";
import { createDomView, enableReactAct } from "../../tests/dom_test_helpers";
import { ChronicleJumpBar } from "./ChronicleJumpBar";
import { ChronicleNow } from "./ChronicleNow";

enableReactAct();

const noop = () => {};

it.each([
  { language: "en", code: "authWait", stored: "제공업체 로그인을 기다리고 있습니다", expected: "Waiting for someone to sign in to the provider." },
  { language: "ko", code: "authWait", stored: "제공업체 로그인을 기다리고 있습니다", expected: "제공업체 로그인을 기다리고 있습니다." },
  { language: "en", code: "authResumed", stored: "로그인 후 작업을 재개했습니다", expected: "Work resumed after sign-in." },
  { language: "ko", code: "authResumed", stored: "로그인 후 작업을 재개했습니다", expected: "로그인 후 작업을 재개했습니다." },
] as const)("$language $code localizes the detail and jump bar", async ({ language, code, stored, expected }) => {
  const view = createDomView();
  const card: CardRow = {
    id: "card", folderId: "folder", title: "Card", request: "", brief: "", attachments: [],
    status: code === "authWait" ? "blocked" : "running",
    blockedKind: code === "authWait" ? "no_report" : null,
    blockedDetail: null, positionKey: "a", queuePositionKey: null, assigneeKind: "session",
    assigneeSessionId: "session", assigneeAgentId: null, assigneeUserId: null,
    nodeId: null, modelPreset: null, version: 1, archived: false,
    createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z",
    now: { text: stored, turn: "outside", ask: null, sessionId: null, updatedAt: "2026-10-01T00:00:00Z", system: { code } },
  };
  const detail: CardDetail = { card, questions: [], sessions: [], reports: [] };
  try {
    await view.render(
      <I18nextProvider i18n={createI18n(language)}>
        <ChronicleNow detail={detail} />
        <ChronicleJumpBar card={card} detail={detail} newReports={0} sessionsOpen={false}
          onStatus={noop} onSessions={noop} onNow={noop} onLatest={noop} />
      </I18nextProvider>,
    );
    expect.soft(view.container.querySelector(".v3-chronicle-now-text")?.textContent).toBe(expected);
    expect(view.container.querySelector(".v3-chronicle-jump-text")?.textContent).toBe(expected);
  } finally {
    await view.dispose();
  }
});
