import { describe, expect, it } from "vitest";
import fixtures from "../../fixtures/markdown-visible-text.json";
import { markdownVisibleText } from "./markdownElements";

// 一覧検索（Rust側）と共有する契約フィクスチャです。
// 同じファイルを src-tauri/src/notes.rs のテストでも読みます。
describe("markdownVisibleText（共通フィクスチャ）", () => {
  it.each(fixtures)("表示テキストが一致する: $input", ({ input, visible }) => {
    expect(markdownVisibleText(input)).toBe(visible);
  });
});

describe("markdownVisibleText（表示と検索の一致）", () => {
  it("描画しない記法の後ろにある要素も表示テキストに反映する", () => {
    expect(markdownVisibleText("![画像](https://example.com/i.png) **太字**")).toBe(
      "![画像](https://example.com/i.png) 太字",
    );
    expect(
      markdownVisibleText("![画像](https://example.com/i.png) [文字](https://example.org)"),
    ).toBe("![画像](https://example.com/i.png) 文字");
    expect(markdownVisibleText("<https://example.com> **太字**")).toBe(
      "<https://example.com> 太字",
    );
    expect(markdownVisibleText("> 引用\n# 見出し")).toBe("> 引用\n見出し");
    expect(markdownVisibleText("```\ncode\n```\n# 見出し")).toBe("```\ncode\n```\n見出し");
  });

  it("同行入れ子リストの内側は生テキストのままにする", () => {
    expect(markdownVisibleText("- - 項目")).toBe("- 項目");
    expect(markdownVisibleText("- - [ ] 項目")).toBe("- [ ] 項目");
    expect(markdownVisibleText("- - [x] 済み")).toBe("- [x] 済み");
    expect(markdownVisibleText("- - - あ")).toBe("- - あ");
    expect(markdownVisibleText("1. - 項目")).toBe("- 項目");
    expect(markdownVisibleText("- 1. 項目")).toBe("1. 項目");
    // 内側の本文にある太字やリンクは通常通り表示されます。
    expect(markdownVisibleText("- - **太字**")).toBe("- 太字");
  });

  it("対象外の箇条書きとその配下、番号リスト内の[ ]は生テキストのままにする", () => {
    expect(markdownVisibleText("* [ ] 項目")).toBe("* [ ] 項目");
    expect(markdownVisibleText("* 親\n    - 子")).toBe("* 親\n    - 子");
    expect(markdownVisibleText("- 親\n    * 子\n        - 孫")).toBe("親\n    * 子\n        - 孫");
    expect(markdownVisibleText("1. [ ] 項目")).toBe("[ ] 項目");
    expect(markdownVisibleText("1. [x] 済み")).toBe("[x] 済み");
  });

  it("参照リンク定義は生テキストのままにする", () => {
    expect(markdownVisibleText("[id]: https://example.com")).toBe("[id]: https://example.com");
  });
});
