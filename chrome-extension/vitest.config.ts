import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    ...(process.env.CI === "true" ? {} : { maxWorkers: 2 }),
    environment: "node",
    include: ["src/**/*.test.ts"],
    setupFiles: ["./test/setup.ts"],
  },
});
