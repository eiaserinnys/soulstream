import { describe, expect, it } from "vitest";
import { lensStrength } from "./lens";

describe("lensStrength", () => {
  it("블랙홀이 시선 정면(깊이 비율 1)이면 렌즈 세기는 1이다", () => {
    expect(lensStrength(1, 1)).toBe(1);
    expect(lensStrength(2, 2)).toBe(1);
  });

  it("깊이 비율이 약 0.03이면 렌즈를 하지 않는다", () => {
    expect(lensStrength(0.03, 1)).toBe(0);
    expect(lensStrength(0.02, 0.625)).toBe(0);
    expect(lensStrength(0, 1)).toBe(0);
  });

  it("그 사이 구간에서 단조롭게 커진다", () => {
    const samples = [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8].map((ratio) => lensStrength(ratio, 1));
    expect(samples[0]).toBe(0);
    expect(samples[6]).toBe(1);
    for (let i = 1; i < samples.length; i++) expect(samples[i]).toBeGreaterThan(samples[i - 1]!);
  });
});
