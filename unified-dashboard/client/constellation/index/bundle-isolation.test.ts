import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error build-time check script is plain ESM without a declaration file
import { CONSTELLATION_ENGINE_MARKER, CONSTELLATION_INDEX_MARKER, checkConstellationBundle } from "../../../scripts/check-constellation-bundle.mjs";

const directories: string[] = [];

function dist(files: Record<string, string>): string {
  const directory = mkdtempSync(join(tmpdir(), "constellation-bundle-"));
  directories.push(directory);
  mkdirSync(join(directory, "assets"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(directory, name), content);
  return directory;
}

function healthy(overrides: Record<string, string> = {}): string {
  return dist({
    "index.html": '<script type="module" src="/assets/main-abc.js"></script>',
    "sw.js": 'precacheAndRoute([{url:"/assets/main-abc.js"}]);',
    "assets/main-abc.js": "console.log('main');",
    "assets/ConstellationIndexPage-abc.js": `const marker="${CONSTELLATION_INDEX_MARKER}";`,
    "assets/engine-abc.js": `const float radiusScale=1;`,
    ...overrides,
  });
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("constellation bundle isolation", () => {
  it("화면과 엔진 청크가 진입 문서와 서비스워커 사전 캐시에 없으면 통과한다", () => {
    const result = checkConstellationBundle(healthy());
    expect(result.indexChunks).toEqual(["ConstellationIndexPage-abc.js"]);
    expect(result.engineChunks).toEqual(["engine-abc.js"]);
  });

  it("화면 청크가 진입 문서에 실리면 실패한다", () => {
    const directory = healthy({
      "index.html": '<link rel="modulepreload" href="/assets/ConstellationIndexPage-abc.js">',
    });
    expect(() => checkConstellationBundle(directory)).toThrow(/ConstellationIndexPage-abc\.js/);
  });

  it("엔진 청크가 서비스워커 사전 캐시에 실리면 실패한다", () => {
    const directory = healthy({
      "sw.js": 'precacheAndRoute([{url:"/assets/engine-abc.js"}]);',
    });
    expect(() => checkConstellationBundle(directory)).toThrow(/engine-abc\.js/);
  });

  it("화면 청크를 찾지 못하면 실패한다", () => {
    const directory = healthy({
      "assets/ConstellationIndexPage-abc.js": "console.log('screen');",
    });
    expect(() => checkConstellationBundle(directory)).toThrow(/화면/);
  });

  it("엔진 청크를 찾지 못하면 실패한다", () => {
    const directory = healthy({
      "assets/engine-abc.js": "console.log('engine');",
    });
    expect(() => checkConstellationBundle(directory)).toThrow(/엔진/);
  });
});
