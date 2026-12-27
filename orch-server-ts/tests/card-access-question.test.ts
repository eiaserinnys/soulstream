import { expect, it } from "vitest";
import { accessQuestion } from "../src/cards/card_access_question.js";

const target = { agentId:"worker", nodeId:"office", modelPreset:"preset", available:true, reason:null };
it.each([
  ["ko","시작되지 않았습니다"], ["ja","開始されていません"],
  ["zh-Hans","尚未启动"], ["en","hasn't started"], [undefined,"hasn't started"],
] as const)("explains both refusals in %s", (language, opening) => {
  const account = accessQuestion("account",target,{language,provider:"provider"});
  expect(account).toContain(opening);
  expect(account).toContain("provider");
  expect(account).toContain("office");
  const profile = accessQuestion("profile",target,{language});
  expect(profile).toContain(opening);
  expect(profile).toContain("worker");
});

it.each([
  ["ko","했어","실행 중"], ["ja","対応しました","実行中"],
  ["zh-Hans","我已处理","执行中"], ["en","I did it","Running"],
] as const)("names the retry and start controls without a preset in %s", (language, retry, running) => {
  const text = accessQuestion("account",{...target,modelPreset:null},{language});
  expect(text).toContain(retry);
  expect(text).toContain(running);
  expect(text).toContain("office");
  expect(text).not.toContain("  ");
});
