import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import pino from "pino";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { startPersistentForegroundTurn } from "../../src/engine/claude_sdk_persistent_turn_handoff.js";
import { makeUserMessage } from "../../src/engine/claude_sdk_user_message.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "claude-images-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function png(value: string) {
  const path = join(dir, value + ".png");
  writeFileSync(path, value);
  return path;
}

const prompt = { type: "text", text: "질문" };
const image = (value: string) => ({
  type: "image",
  source: { type: "base64", media_type: "image/png", data: Buffer.from(value).toString("base64") },
});
const notes = (paths: string[]) => paths.map(path => `[첨부 파일 로컬 경로: ${path}]`).join("\n");
const notice = (...paths: string[]) => ({ type: "text", text: expect.stringContaining(notes(paths)) });

it("소량 이미지는 안내 없이 원래 순서를 유지한다", () => {
  expect(makeUserMessage(prompt.text, [png("a"), png("b")]).message.content)
    .toEqual([prompt, image("a"), image("b")]);
});

it("총량을 넘으면 더 오래된 작은 이미지로 빈자리를 채우지 않는다", () => {
  const paths = ["a", "bbbb", "c", "d"].map(png);
  const onImagesOmitted = vi.fn();
  const message = makeUserMessage(prompt.text, paths, undefined, {
    maxTotalImageBase64Bytes: 12, onImagesOmitted,
  });
  expect(message.message.content).toEqual([prompt, image("c"), image("d"), notice(...paths.slice(0, 2))]);
  expect(onImagesOmitted).toHaveBeenCalledExactlyOnceWith({
    totalImages: 4, inlinedImages: 2, omittedImages: 2, inlinedBase64Bytes: 8,
    omittedPaths: paths.slice(0, 2),
  });
});

it("개수 상한까지 최신 이미지부터 선택한다", () => {
  const old = png("a");
  expect(makeUserMessage(prompt.text, [old, png("b"), png("c")], undefined, {
    maxInlineImages: 2,
  }).message.content).toEqual([prompt, image("b"), image("c"), notice(old)]);
});

it("개별 상한을 넘은 이미지만 경로로 보내며 전부 제외할 수도 있다", () => {
  const big = png("bbbb");
  const options = { maxSingleImageBase64Bytes: 4 };
  expect(makeUserMessage(prompt.text, [png("a"), big, png("c")], undefined, options).message.content)
    .toEqual([prompt, image("a"), image("c"), notice(big)]);
  expect(makeUserMessage(prompt.text, [big], undefined, options).message.content)
    .toEqual([prompt, notice(big)]);
});

it("360 MiB 분량의 이미지를 기본 상한으로 직렬화하고 일반 턴에 전달한다", () => {
  const mib = 1024 * 1024;
  const file = join(dir, "source.png");
  writeFileSync(file, Buffer.alloc(6 * mib));
  const paths = Array.from({ length: 45 }, (_, index) => {
    const path = join(dir, index + ".png");
    symlinkSync(file, path);
    return path;
  });
  function check(message: SDKUserMessage) {
    expect(JSON.stringify(message).length).toBeLessThan(70 * mib);
    const blocks = message.message.content;
    if (typeof blocks === "string") throw new Error("이미지 블록 누락");
    expect(blocks.map(block => block.type)).toEqual(["text", ...Array(8).fill("image"), "text"]);
    const last = blocks.at(-1);
    expect(last?.type === "text" && last.text.split("\n").slice(1).join("\n"))
      .toBe(notes(paths.slice(0, 37)));
  }
  check(makeUserMessage(prompt.text, paths));
  type Turn = Parameters<typeof startPersistentForegroundTurn>[0];
  const enqueueInput = vi.fn(({ message }: { message: SDKUserMessage }) => {
    check(message);
    return { enqueued: true };
  });
  startPersistentForegroundTurn({
    options: { agentSessionId: "test", prompt: prompt.text, workspaceDir: dir, imageAttachmentPaths: paths },
    signal: new AbortController().signal,
    activeForeground: null,
    runtime: {
      snapshot: () => ({ foregroundPhase: "idle" }), enqueueInput, beginForegroundTurn: vi.fn(),
    } as unknown as Turn["runtime"],
    turnInactivityWatchdog: { arm: vi.fn() } as unknown as Turn["turnInactivityWatchdog"],
    followupWatchdog: {} as Turn["followupWatchdog"],
    logger: pino({ level: "silent" }),
    cachedResultForInput: vi.fn(),
    setActiveForeground: vi.fn(),
  });
  expect(enqueueInput).toHaveBeenCalledOnce();
});

it("지원하지 않는 확장자와 없는 파일의 오류를 유지한다", () => {
  const missing = join(dir, "missing.png");
  expect(() => makeUserMessage("질문", ["file.txt"])).toThrow("Unsupported image attachment type: file.txt");
  expect(() => makeUserMessage("질문", [missing])).toThrow(`Failed to read image attachment ${missing}: ENOENT`);
});
