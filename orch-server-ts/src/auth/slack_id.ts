export function parseSlackId(value: unknown): string | null | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return /^[UW][A-Z0-9]{6,20}$/.test(trimmed) ? trimmed : undefined;
}
