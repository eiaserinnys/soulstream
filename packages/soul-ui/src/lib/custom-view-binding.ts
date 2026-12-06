export function validPublishOrigins(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => {
    if (typeof item !== "string" || !/^https?:\/\/[^\s/?#;"'*\\]+$/i.test(item)) return false;
    try { const url = new URL(item); return !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash; }
    catch { return false; }
  });
}

export function customViewCsp(origins: readonly string[] = []): string {
  const safeOrigins = validPublishOrigins(origins);
  return ["default-src 'none'", "style-src 'unsafe-inline'", "script-src 'unsafe-inline'", "img-src data: https:",
    `frame-src ${safeOrigins.length ? safeOrigins.join(" ") : "'none'"}`].join("; ") + ";";
}

export interface CustomViewBindingRecord {
  title?: string | null;
  status?: string | null;
  completed?: number | string | null;
  total?: number | string | null;
}
