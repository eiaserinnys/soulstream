import { defineConfig, devices } from "@playwright/test";
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(here,"..");
export default defineConfig({
 testDir:here,testMatch:process.env.PROBE_MATCH??"card2042-probe.qa.ts",workers:1,retries:0,timeout:90000,reporter:[["list"]],outputDir:path.join(root,"test-results/card2042-probe"),
 use:{...devices["Desktop Chrome"],baseURL:"http://127.0.0.1:4198",trace:"off"},
 webServer:{command:`node "${realpathSync(path.join(root,"node_modules/vite/bin/vite.js"))}" preview --host 127.0.0.1 --port 4198 --strictPort`,cwd:root,url:"http://127.0.0.1:4198",env:{VITE_API_BASE:"http://127.0.0.1:5200"},reuseExistingServer:false,timeout:60000},
});
