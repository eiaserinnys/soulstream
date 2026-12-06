export function createInstallationSettingsFixture(search: string): typeof fetch {
  const query = new URLSearchParams(search);
  const state = query.get("installation") ?? "set";
  const save = query.get("installationSave") ?? "success";
  const long = Array.from({ length: 5 }, (_, i) => `https://long-example-${i}-installation.example.test`);
  let origins = { value: state === "empty" ? null : { origins: state === "long" ? long : ["https://pages.example.test"] } as unknown, version: state === "empty" ? 0 : 1, source: "settings" };
  let catalogs = { value: state === "empty" ? null : { skillCatalogNodeId: "11111111-1111-4111-8111-111111111111", domainCatalogNodeId: "22222222-2222-4222-8222-222222222222" } as unknown, version: state === "empty" ? 0 : 1, source: "settings" };
  const timezoneState = query.get("timezone") ?? "set";
  let timezone = { value: timezoneState === "empty" ? null : { timezone: "America/New_York" } as unknown, version: timezoneState === "empty" ? 0 : 1, source: timezoneState === "empty" ? "default" : "settings" };
  return async (input, init) => {
    const isOrigins = String(input).endsWith("publish-origins");
    const isTimezone = String(input).endsWith("system-timezone");
    if (init?.method !== "PUT") {
      if (isTimezone) {
        if (timezoneState === "loading") return new Promise<Response>(() => {});
        if (timezoneState === "failure") return Response.json({ detail: { error: { message: "설정 저장소에 연결하지 못했습니다." } } }, { status: 503 });
        return Response.json(timezone);
      }
      if (state === "loading") return new Promise<Response>(() => {});
      if (state === "failure") return Response.json({ detail: { error: { message: "설정 저장소에 연결하지 못했습니다." } } }, { status: 503 });
      return Response.json(isOrigins ? origins : catalogs);
    }
    if (isTimezone) {
      if (timezoneState === "conflict") return Response.json({}, { status: 409 });
      if (timezoneState === "invalid") return Response.json({ detail: { error: { code: "INSTALLATION_SETTINGS_INVALID", message: "Invalid installation settings", issues: [{ path: ["timezone"], message: "Invalid timezone" }] } } }, { status: 422 });
      timezone = { value: JSON.parse(String(init.body)).value as unknown, version: timezone.version + 1, source: "settings" };
      return Response.json(timezone);
    }
    if (save === "conflict") return Response.json({}, { status: 409 });
    if (save === "invalid") return Response.json({ detail: { error: { code: "INSTALLATION_SETTINGS_INVALID", message: "Invalid installation settings", issues: [{ path: isOrigins ? ["origins", "1"] : [query.get("installationInvalidField") === "domain" ? "domainCatalogNodeId" : "skillCatalogNodeId"], message: "Invalid value" }] } } }, { status: 422 });
    const next = { value: JSON.parse(String(init.body)).value as unknown, version: (isOrigins ? origins : catalogs).version + 1, source: "settings" };
    if (isOrigins) origins = next; else catalogs = next;
    return Response.json(next);
  };
}
