import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dashboard = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(dashboard, "dist");
const marker = "const float radiusScale=";

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!existsSync(dist)) fail(`빌드 결과가 없습니다: ${dist}`);
const assets = resolve(dist, "assets");
const bundles = readdirSync(assets).filter((name) => name.endsWith(".js"));
const engineChunks = bundles.filter((name) => readFileSync(resolve(assets, name), "utf8").includes(marker));
if (!engineChunks.length) fail(`엔진 셰이더 청크를 찾지 못했습니다. 표지: ${marker}`);

const index = readFileSync(resolve(dist, "index.html"), "utf8");
const sw = existsSync(resolve(dist, "sw.js")) ? readFileSync(resolve(dist, "sw.js"), "utf8") : "";
for (const chunk of engineChunks) {
  if (index.includes(chunk)) fail(`엔진 청크가 진입 문서에 실렸습니다: ${chunk}`);
  if (sw.includes(chunk)) fail(`엔진 청크가 서비스워커 사전 캐시에 실렸습니다: ${chunk}`);
}
console.log(`constellation bundle isolation: ${engineChunks.join(", ")} (entry/precache 없음)`);
