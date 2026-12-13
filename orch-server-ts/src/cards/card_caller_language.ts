type Language = "ko" | "en" | "ja" | "zh-Hans";
type Dependencies = {
  ownerEmail: (cardId: string) => Promise<string | null>;
  resolveAccountLanguage: (email: string) => Promise<Language | undefined>;
};

export async function queuedCardCallerInfo(cardId: string, deps: Dependencies) {
  const email = await deps.ownerEmail(cardId);
  const language = email ? await deps.resolveAccountLanguage(email) : undefined;
  return { source: "system" as const, ...(email ? { email } : {}), ...(language ? { language } : {}) };
}

export async function browserCardCallerInfo(cardId: string, actorEmail: string | null | undefined, deps: Dependencies) {
  const email = actorEmail?.includes("@") ? actorEmail : await deps.ownerEmail(cardId);
  const language = email ? await deps.resolveAccountLanguage(email) : undefined;
  return { source: "browser" as const, ...(language ? { language } : {}) };
}
