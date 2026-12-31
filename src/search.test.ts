import { describe, expect, it } from "vitest";
import { findMatches, splitSearchTerms } from "./search";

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

describe("findMatchesのMarkdown表示", () => {
  const memo = [
    "# 買い物",
    "- 牛乳",
    "- [ ] 卵",
    "1. 手順",
    "**太字**と`code`と[文字](https://example.com)",
    "通常の-ハイフン",
  ].join("\n");

  it("隠れた記号だけの一致は数えない", () => {
    expect(findMatches(memo, "#", true)).toEqual([]);
    expect(findMatches(memo, "**", true)).toEqual([]);
    expect(findMatches(memo, "`", true)).toEqual([]);
    expect(findMatches(memo, "example.com", true)).toEqual([]);
    expect(findMatches(memo, "[ ]", true)).toEqual([]);
    // 番号リストの番号も構造として対象外です。
    expect(findMatches(memo, "1", true)).toEqual([]);
    expect(findMatches(memo, "1.", true)).toEqual([]);
  });

  it("表示されている文字は従来通り一致する", () => {
    expect(findMatches(memo, "買い物", true)).toHaveLength(1);
    expect(findMatches(memo, "太字", true)).toHaveLength(1);
    expect(findMatches(memo, "code", true)).toHaveLength(1);
    expect(findMatches(memo, "文字", true)).toHaveLength(1);
    // 本文中の数字は従来通り対象です。
    expect(findMatches("1. 手順1", "1", true)).toEqual([{ start: 5, end: 6 }]);
    // 本文中のハイフンは表示されるため対象です。
    expect(findMatches(memo, "-", true)).toHaveLength(1);
  });

  it("記号と本文にまたがる一致は数えない", () => {
    expect(findMatches(memo, "**太字", true)).toEqual([]);
    expect(findMatches(memo, "# 買い物", true)).toEqual([]);
  });

  it("Markdownでなければ生テキスト全体が対象", () => {
    expect(findMatches(memo, "#")).toHaveLength(1);
    expect(findMatches(memo, "example.com")).toHaveLength(1);
  });

  it("引用内・親のない深い字下げ・段落直後の番号は生テキストのまま対象", () => {
    expect(findMatches("> - [] 項目", "-", true)).toHaveLength(1);
    expect(findMatches("> - [] 項目", "[]", true)).toHaveLength(1);
    expect(findMatches("> 1. 項目", "1", true)).toHaveLength(1);
    expect(findMatches("    - 項目", "-", true)).toHaveLength(1);
    expect(findMatches("\t- 項目", "-", true)).toHaveLength(1);
    expect(findMatches("文章\n2. 項目", "2", true)).toHaveLength(1);
    // 通常のリスト記号は従来通り対象外です。
    expect(findMatches("- 親\n    - 子", "-", true)).toEqual([]);
    expect(findMatches("- 親\n  - 子\n    - 孫", "-", true)).toEqual([]);
    expect(findMatches("文章\n1. 項目", "1", true)).toEqual([]);
  });

  it("描画しない記法は生テキストのまま対象", () => {
    const raw = "```\n# コード\n```\n__太字__";
    expect(findMatches(raw, "#", true)).toHaveLength(1);
    expect(findMatches(raw, "__", true)).toHaveLength(2);
  });
});

describe("splitSearchTerms", () => {
  it("半角・全角スペース区切りで分け、空の語を除く", () => {
    expect(splitSearchTerms("牛乳 卵")).toEqual(["牛乳", "卵"]);
    expect(splitSearchTerms("牛乳　卵")).toEqual(["牛乳", "卵"]);
    expect(splitSearchTerms("  牛乳   卵  ")).toEqual(["牛乳", "卵"]);
    expect(splitSearchTerms("")).toEqual([]);
    expect(splitSearchTerms("   ")).toEqual([]);
  });
});
