import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dashboard = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const CONSTELLATION_ENGINE_MARKER = "const float radiusScale=";
export const CONSTELLATION_INDEX_MARKER = "constellation-index-surface";

export function checkConstellationBundle(distDir = resolve(dashboard, "dist")) {
  if (!existsSync(distDir)) throw new Error(`빌드 결과가 없습니다: ${distDir}`);
  const assets = resolve(distDir, "assets");
  const bundles = readdirSync(assets).filter((name) => name.endsWith(".js"));
  const read = (name) => readFileSync(resolve(assets, name), "utf8");
  const engineChunks = bundles.filter((name) => read(name).includes(CONSTELLATION_ENGINE_MARKER));
  if (!engineChunks.length) throw new Error(`엔진 셰이더 청크를 찾지 못했습니다. 표지: ${CONSTELLATION_ENGINE_MARKER}`);
  const indexChunks = bundles.filter((name) => read(name).includes(CONSTELLATION_INDEX_MARKER));
  if (!indexChunks.length) throw new Error(`화면 청크를 찾지 못했습니다. 표지: ${CONSTELLATION_INDEX_MARKER}`);

  const index = readFileSync(resolve(distDir, "index.html"), "utf8");
  const sw = existsSync(resolve(distDir, "sw.js")) ? readFileSync(resolve(distDir, "sw.js"), "utf8") : "";
  for (const chunk of [...indexChunks, ...engineChunks]) {
    if (index.includes(chunk)) throw new Error(`화면 또는 엔진 청크가 진입 문서에 실렸습니다: ${chunk}`);
    if (sw.includes(chunk)) throw new Error(`화면 또는 엔진 청크가 서비스워커 사전 캐시에 실렸습니다: ${chunk}`);
  }
  return { indexChunks, engineChunks };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { indexChunks, engineChunks } = checkConstellationBundle();
    console.log(`constellation bundle isolation: ${[...indexChunks, ...engineChunks].join(", ")} (entry/precache 없음)`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
