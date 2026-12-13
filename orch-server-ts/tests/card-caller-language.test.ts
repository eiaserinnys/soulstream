import { describe, expect, it } from "vitest";
import { browserCardCallerInfo, queuedCardCallerInfo } from "../src/cards/card_caller_language.js";

describe("card caller language", () => {
  const deps = {
    ownerEmail: async (id: string) => `${id}@example.test`,
    resolveAccountLanguage: async (email: string) => email.startsWith("en@") ? "en" as const : "ko" as const,
  };
  it.each(["en", "ko"] as const)("uses the %s owner's language", async language => {
    expect(await queuedCardCallerInfo(language, deps)).toEqual({ source: "system", email: `${language}@example.test`, language });
    expect(await browserCardCallerInfo(language, undefined, deps)).toEqual({ source: "browser", language });
    expect(await browserCardCallerInfo("other", `${language}@example.test`, deps)).toEqual({ source: "browser", language });
  });
});
