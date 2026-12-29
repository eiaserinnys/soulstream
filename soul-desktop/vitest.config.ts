import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    ...(process.env.CI === "true" ? {} : { maxWorkers: 2 }),
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test-setup.ts"],
    include: ["src/**/__tests__/**/*.test.ts"],
  },
});
