export function normalizeUnitKey(unitKey?: string | null): string {
  return unitKey?.trim() ?? "";
}

export function buildCardSubjectKey(cardId: string, unitKey?: string | null): string {
  const normalized = normalizeUnitKey(unitKey);
  return normalized === "" ? cardId : `${cardId}:${normalized}`;
}

export function parseCardSubjectKey(subjectKey: string): { cardId: string; unitKey: string } {
  const separator = subjectKey.indexOf(":");
  if (separator < 0) return { cardId: subjectKey, unitKey: "" };
  return { cardId: subjectKey.slice(0, separator), unitKey: subjectKey.slice(separator + 1) };
}
