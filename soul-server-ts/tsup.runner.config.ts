import { defineConfig } from "tsup";
import { join } from "node:path";

export default defineConfig({
  entry: { runner_entry: "src/runner/runner_entry.ts" },
  outDir: join(process.env.SOUL_DIST_DIR ?? "dist", "runner"),
  format: ["esm"],
  platform: "node",
  target: "node24",
  clean: false,
  splitting: true,
  esbuildOptions(options) { options.chunkNames = "chunk-[hash]"; },
  sourcemap: true,
  banner: {
    js: "import { createRequire as __soulstreamCreateRequire } from 'node:module'; const require = __soulstreamCreateRequire(import.meta.url);",
  },
  // Immutable snapshots contain no node_modules. Bundle every JavaScript
  // runtime dependency; node: built-ins and external Claude/Codex CLIs remain
  // outside the file set by contract.
  noExternal: [/.*/],
});
