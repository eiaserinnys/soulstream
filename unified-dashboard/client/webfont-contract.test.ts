import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const fontFaces = (css: string) => [...css.matchAll(/@font-face\s*\{([^}]*)\}/gs)].map((match) => match[1] ?? "");

it("loads the bundled variable webfont through the shared web entry", () => {
  const css = read("./globals.css");
  expect(read("./main.tsx")).toContain('import "./globals.css";');
  expect(css).toMatch(/@font-face\s*\{[^}]*font-family:\s*"Pretendard Variable"/s);
  expect(css).toContain('url("/fonts/pretendard/1.3.9/PretendardVariable.woff2") format("woff2")');
  expect(css).toContain("font-weight: 100 900;");
  expect(css).toContain("font-style: normal;");
  expect(css).toContain("font-display: swap;");
  const font = readFileSync(new URL("../public/fonts/pretendard/1.3.9/PretendardVariable.woff2", import.meta.url));
  expect(font.subarray(0, 4).toString()).toBe("wOF2");
  expect(read("../public/fonts/pretendard/1.3.9/OFL.txt")).toContain("SIL OPEN FONT LICENSE Version 1.1");
});

it("bundles IBM Plex Mono locally with its OFL license and no remote font host", () => {
  const css = read("./globals.css");
  expect(css).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net/);
  const faces = fontFaces(css).filter((block) => block.includes('font-family: "IBM Plex Mono"'));
  for (const [name, weight] of [
    ["IBMPlexMono-Regular.woff2", "400"],
    ["IBMPlexMono-Medium.woff2", "500"],
    ["IBMPlexMono-SemiBold.woff2", "600"],
  ] as const) {
    const face = faces.find((block) => block.includes(`/fonts/ibm-plex-mono/${name}`));
    expect(face, name).toBeDefined();
    expect(face).toContain('format("woff2")');
    expect(face).toMatch(new RegExp(`font-weight:\\s*${weight}\\s*;`));
    expect(face).toContain("font-style: normal;");
    expect(face).toContain("font-display: swap;");
    const font = readFileSync(new URL(`../public/fonts/ibm-plex-mono/${name}`, import.meta.url));
    expect(font.subarray(0, 4).toString()).toBe("wOF2");
  }
  expect(read("../public/fonts/ibm-plex-mono/OFL.txt")).toContain("SIL OPEN FONT LICENSE Version 1.1");
});
