/** @vitest-environment happy-dom */
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { describe, expect, it, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@soulstream/i18n";
import { Login } from "./Login";
vi.mock("../../providers/AuthProvider", () => ({ useAuth: () => ({ ldapLoginEnabled: true, ldapLogin: vi.fn(), passwordLoginEnabled: true, passwordLogin: vi.fn() }) }));
describe("login language", () => {
  it.each([
    ["en", "Directory username", "Sign in with LDAP"],
    ["ko", "디렉터리 사용자 이름", "LDAP로 로그인"],
    ["ja", "ディレクトリのユーザー名", "LDAP でログイン"],
    ["zh-Hans", "目录用户名", "使用 LDAP 登录"],
  ] as const)("localizes the LDAP form in %s", async (language, label, button) => {
    const i18n = await createI18n(language);
    for (const key of ["legacy","accept","single","invite","revoke"]) expect(i18n.getResource(language,"admin","users."+key) ?? i18n.getResource(language,"translation","admin.users."+key)).toBeTruthy();
    const host = document.createElement("div");
    const root = createRoot(host);
    flushSync(() => root.render(createElement(I18nextProvider, { i18n }, createElement(Login))));
    expect(host.textContent).toContain(label);
    expect(host.textContent).toContain(button);
    flushSync(() => root.unmount());
  });
  it.each([["en", "Sign in to continue"], ["ko", "계속하려면 로그인하세요"]] as const)("renders %s", async (language, message) => {
    const i18n = await createI18n(language);
    const host = document.createElement("div");
    const root = createRoot(host);
    flushSync(() => root.render(createElement(I18nextProvider, { i18n }, createElement(Login))));
    expect(host.textContent).toContain(message);
    flushSync(() => root.unmount());
  });
});
