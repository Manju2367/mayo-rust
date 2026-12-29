import { describe, expect, it } from "vitest";
import { nextWrappedIndex } from "./wrappedIndex";

describe("nextWrappedIndex", () => {
  it("進む・戻るで1つずつ移動する", () => {
    expect(nextWrappedIndex(0, 1, 3)).toBe(1);
    expect(nextWrappedIndex(2, -1, 3)).toBe(1);
  });

  it("端では反対側へ回り込む", () => {
    expect(nextWrappedIndex(2, 1, 3)).toBe(0);
    expect(nextWrappedIndex(0, -1, 3)).toBe(2);
  });

  it("未選択（範囲外）では方向に応じた端を返す", () => {
    expect(nextWrappedIndex(-1, 1, 3)).toBe(0);
    expect(nextWrappedIndex(-1, -1, 3)).toBe(2);
  });

  it("現在位置が末尾より先でも回り込む", () => {
    expect(nextWrappedIndex(5, 1, 3)).toBe(0);
    expect(nextWrappedIndex(5, -1, 3)).toBe(1);
  });

  it("空の一覧では -1 を返す", () => {
    expect(nextWrappedIndex(0, 1, 0)).toBe(-1);
    expect(nextWrappedIndex(-1, -1, 0)).toBe(-1);
  });
});
