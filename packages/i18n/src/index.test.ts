import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { appDictionaries } from "./app";
import { desktopDictionaries } from "./desktop";
import { createI18n, dictionaries, resolveLanguage } from "./index";
import { widgetDictionaries } from "./widget";

describe("language selection", () => {
  it.each([
    ["en", ["ko-KR"], "en"],
    [undefined, ["ko-KR"], "ko"],
    [undefined, ["fr-FR"], "en"],
    ["fr", ["ko-KR"], "ko"],
    [undefined, ["ja-JP"], "ja"],
    [undefined, ["zh-CN"], "zh-Hans"],
    [undefined, ["ZH-hANS-CN"], "zh-Hans"],
    [undefined, ["zh-SG"], "zh-Hans"],
    [undefined, ["zh"], "zh-Hans"],
    [undefined, ["zh-TW"], "en"],
    [undefined, ["zh-HK", "zh-MO", "zh-Hant-CN", "en-GB", "ja-JP"], "en"],
    [undefined, ["zh-TW", "ja-JP"], "ja"],
    ["ja", ["en-US"], "ja"],
    ["zh-Hans", ["ja-JP"], "zh-Hans"],
  ] as const)("resolves account %s and browser %j to %s", (account, browser, expected) => {
    expect(resolveLanguage(account, browser)).toBe(expected);
  });
});

function flatten(value: Record<string, unknown>, prefix = ""): [string, string][] {
  return Object.entries(value).flatMap(([key, item]) =>
    typeof item === "string" ? [[prefix + key, item]] : flatten(item as Record<string, unknown>, prefix + key + "."));
}

function placeholders(value: string): string[] {
  return [...value.matchAll(/{{[^{}]+}}|\$t\([^)]*\)|<\/?(?:[a-zA-Z][\w-]*|\d+)(?:\s+[^<>]*?)?\/?>/g)]
    .map(([token]) => token)
    .sort();
}

describe.each([
  ["web dictionaries", dictionaries],
  ["app dictionaries", appDictionaries],
  ["desktop dictionaries", desktopDictionaries],
  ["widget dictionaries", widgetDictionaries],
] as const)("%s", (_name, resources) => {
  const korean = flatten(resources.ko);
  const translatedLanguages = ["en", "ja", "zh-Hans"] as const;

  it.each(translatedLanguages)("has the same keys in Korean and %s", language => {
    expect(flatten(resources[language]).map(([key]) => key).sort()).toEqual(korean.map(([key]) => key).sort());
  });

  it.each(translatedLanguages)("preserves Korean placeholders in %s", language => {
    const translated = new Map(flatten(resources[language]));
    const differences = korean.flatMap(([key, source]) => {
      const value = translated.get(key);
      return value !== undefined && JSON.stringify(placeholders(source)) !== JSON.stringify(placeholders(value))
        ? [{ language, key, ko: source, value }]
        : [];
    });
    expect(differences).toEqual([]);
  });
});

it("loads the app card dictionary in every language", () => {
  for (const language of ["ko", "en", "ja", "zh-Hans"] as const) {
    expect(Object.keys(appDictionaries[language])).toContain("app-cards");
  }
});

it("loads the app planner dictionary in every language", () => {
  for (const language of ["ko", "en", "ja", "zh-Hans"] as const) {
    expect(Object.keys(appDictionaries[language])).toContain("app-planner");
  }
});

it("loads the app chat dictionary in every language", () => {
  for (const language of ["ko", "en", "ja", "zh-Hans"] as const) {
    expect(Object.keys(appDictionaries[language])).toContain("app-chat");
  }
});

it("loads the app session dictionary in every language", () => {
  for (const language of ["ko", "en", "ja", "zh-Hans"] as const) {
    expect(Object.keys(appDictionaries[language])).toContain("app-sessions");
  }
});

it.each(Object.entries(appDictionaries))("%s app copy has no indentation after line breaks", (_language, dictionary) => {
  const appCopy = { shell: dictionary["app-shell"], settings: dictionary["app-settings"], chat: dictionary["app-chat"] };
  expect(flatten(appCopy).filter(([, value]) => /\n[^\S\n]/.test(value)).map(([key]) => key)).toEqual([]);
});

it("carries the desktop and widget copy in every language", () => {
  for (const language of ["ko", "en", "ja", "zh-Hans"] as const) {
    expect(desktopDictionaries[language].desktop).toBeDefined();
    expect(widgetDictionaries[language].cards.widget).toBeDefined();
  }
});

it.each(["app.ts", "desktop.ts", "widget.ts", "languages.ts"])("%s only references local language helpers and JSON", (file) => {
  const source = ts.createSourceFile(file, readFileSync(new URL(file, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
  const imports: string[] = [];
  function visit(node: ts.Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      imports.push((node.moduleSpecifier as ts.StringLiteral).text);
    }
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === "require")) {
      imports.push((node.arguments[0] as ts.StringLiteral | undefined)?.text ?? "");
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  expect(imports.filter(specifier => specifier !== "./languages" && !/^\.\/locales\/[^/]+\/[^/]+\.json$/.test(specifier))).toEqual([]);
  expect(imports.includes("./languages")).toBe(file !== "languages.ts");
});

describe("web fallback", () => {
  it.each([["en", "ko"], ["ko", "en"], ["ja", "en"], ["zh-Hans", "en"]] as const)(
    "falls back from %s to %s when a key is missing",
    (language, fallback) => {
      const instance = createI18n(language);
      const key = `test.fallback.${language}`;
      instance.addResource(fallback, "translation", key, "fallback text");
      expect(instance.t(key)).toBe("fallback text");
    },
  );
});

it.each([dictionaries, appDictionaries])("loads the shared dictionary on each surface", resources => {
  for (const language of ["ko", "en", "ja", "zh-Hans"] as const) {
    expect(Object.keys(resources[language])).toContain("shared");
  }
});

it("keeps the server's chat-ui defaults equal to the Korean dictionary", async () => {
  const { CHAT_UI_KOREAN_DEFAULTS } = await import("../../chat-ui/src/translation.js");
  for (const [key, value] of Object.entries(CHAT_UI_KOREAN_DEFAULTS)) {
    expect(createI18n("ko").t(key, { interpolation: { skipOnVariables: false }, ...Object.fromEntries([...value.matchAll(/{{(\w+)}}/g)].map(match => [match[1], `{{${match[1]}}}`])) })).toBe(value);
  }
});
