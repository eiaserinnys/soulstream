import assert from "node:assert/strict";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("component review web server", () => {
  it("serves the prebuilt bundle in CI", async () => {
    vi.stubEnv("CI", "true");
    vi.resetModules();

    const { default: config } = await import("../playwright.components.config");
    const { webServer } = config;
    assert(webServer && !Array.isArray(webServer));

    expect(webServer.command).toContain(" preview --host ");
  });

  it("starts Vite dev with the dashboard API base for standalone runs", async () => {
    vi.stubEnv("CI", undefined);
    vi.resetModules();

    const { default: config } = await import("../playwright.components.config");
    const { webServer } = config;
    assert(webServer && !Array.isArray(webServer));

    expect(webServer.command).toMatch(/vite\.js" --host /);
    expect(webServer.env?.VITE_API_BASE).toBe("http://127.0.0.1:5200");
  });
});
