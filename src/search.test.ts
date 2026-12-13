import { describe, expect, it } from "vitest";
import { findMatches } from "./search";

describe("findMatches", () => {
  it("空の検索文字列では一致なし", () => {
    expect(findMatches("メモ本文", "")).toEqual([]);
  });

  it("一致範囲をUTF-16位置で返す", () => {
    expect(findMatches("買い物と買い物", "買い物")).toEqual([
      { start: 0, end: 3 },
      { start: 4, end: 7 },
    ]);
  });

  it("大文字小文字を区別しない", () => {
    expect(findMatches("Mayo mayo MAYO", "mayo")).toEqual([
      { start: 0, end: 4 },
      { start: 5, end: 9 },
      { start: 10, end: 14 },
    ]);
  });

  it("正規表現の特殊文字をそのまま検索する", () => {
    expect(findMatches("a.b axb a.b", "a.b")).toEqual([
      { start: 0, end: 3 },
      { start: 8, end: 11 },
    ]);
  });

  it("重なる一致は数えない", () => {
    expect(findMatches("aaa", "aa")).toEqual([{ start: 0, end: 2 }]);
  });

  it("絵文字の後ろでも位置がずれない", () => {
    expect(findMatches("🍙メモ", "メモ")).toEqual([{ start: 2, end: 4 }]);
  });

  it("一致しなければ空配列", () => {
    expect(findMatches("メモ本文", "買い物")).toEqual([]);
  });
});
