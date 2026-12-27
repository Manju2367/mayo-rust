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
