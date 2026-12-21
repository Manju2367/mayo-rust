import { describe, expect, it } from "vitest";
import { clampMemoFontScale } from "./useMemoFontScale";

describe("clampMemoFontScale", () => {
  it("10%刻みに丸める", () => {
    expect(clampMemoFontScale(100)).toBe(100);
    expect(clampMemoFontScale(104)).toBe(100);
    expect(clampMemoFontScale(105)).toBe(110);
  });

  it("50〜200%の範囲に収める", () => {
    expect(clampMemoFontScale(10)).toBe(50);
    expect(clampMemoFontScale(999)).toBe(200);
  });
});
