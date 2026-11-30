import { readFileSync } from "node:fs";

interface Message {
  message: string;
  placeholders?: Record<string, { content: string }>;
}

export function readMessages(language: string): Record<string, Message> {
  const url = new URL(`../public/_locales/${language}/messages.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as Record<string, Message>;
}

/** chrome.i18n over one _locales folder, with Chrome's $name$, $1 and $$ rules. */
export function chromeI18n(language: string) {
  let messages: Record<string, Message> | undefined;
  return {
    getMessage(name: string, substitutions: string | string[] = []): string {
      messages ??= readMessages(language);
      const entry = messages[name];
      if (!entry) return "";
      const values = Array.isArray(substitutions) ? substitutions : [substitutions];
      const fill = (text: string) => text.replace(/\$(\d)/g, (_, index) => values[Number(index) - 1] ?? "");
      return entry.message.replace(/\$(\$|\d|[\w@]+\$)/g, (_match, token: string) => {
        if (token === "$") return "$";
        if (/^\d$/.test(token)) return fill(`$${token}`);
        const key = token.slice(0, -1).toLowerCase();
        const found = Object.entries(entry.placeholders ?? {}).find(([id]) => id.toLowerCase() === key);
        if (!found) throw new Error(`${language}/${name}: unknown placeholder ${key}`);
        return fill(found[1].content);
      });
    },
  };
}
