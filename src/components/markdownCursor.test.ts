// @vitest-environment jsdom
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { defaultKeymap } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import { describe, expect, it } from "vitest";
import { markdownLivePreview } from "./markdownLivePreview";

/**
 * 実物のEditorViewに矢印キーのkeydownを送り、移動後のカーソル位置を返します。
 * カーソル行では記号が通常テキストとして見えるため、記号の中を
 * 1文字ずつ進むと見た目が動かず、押しても何も起きていないように見えます。
 */
function pressArrow(doc: string, cursor: number, key: "ArrowLeft" | "ArrowRight"): number {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [keymap.of(defaultKeymap), markdownLivePreview()],
      selection: EditorSelection.cursor(cursor),
    }),
    parent,
  });
  try {
    ensureSyntaxTree(view.state, doc.length, 5000);
    // パース後の装飾で判定できるよう、選択を当て直して作り直させます。
    view.dispatch({ selection: EditorSelection.cursor(cursor) });
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
    return view.state.selection.main.head;
  } finally {
    view.destroy();
    parent.remove();
  }
}

describe("リストでのカーソル移動", () => {
  it("箇条書きの本文先頭・記号の中・行頭から←1回で前行末へ行く", () => {
    const doc = "前行\n- リスト項目";
    // 前行末は2、行頭は3、本文先頭は5です。
    expect(pressArrow(doc, 5, "ArrowLeft")).toBe(2);
    expect(pressArrow(doc, 4, "ArrowLeft")).toBe(2);
    expect(pressArrow(doc, 3, "ArrowLeft")).toBe(2);
    // 本文の中では通常通り1文字戻ります。
    expect(pressArrow(doc, 6, "ArrowLeft")).toBe(5);
  });

  it("番号リスト・チェックボックス・入れ子でも←1回で前行末へ行く", () => {
    expect(pressArrow("前行\n1. 番号", 6, "ArrowLeft")).toBe(2);
    expect(pressArrow("前行\n- [ ] 未完", 9, "ArrowLeft")).toBe(2);
    expect(pressArrow("前行\n- [] 未完", 8, "ArrowLeft")).toBe(2);
    expect(pressArrow("前行\n    - 入れ子", 9, "ArrowLeft")).toBe(2);
    expect(pressArrow("前行\n    - 入れ子", 5, "ArrowLeft")).toBe(2);
  });

  it("続き行の本文先頭・インデントの中から←1回で前行末へ行く", () => {
    const doc = "- 項目\n  続き行";
    // 前行末は4、続き行の行頭は5、本文先頭は7です。
    expect(pressArrow(doc, 7, "ArrowLeft")).toBe(4);
    expect(pressArrow(doc, 6, "ArrowLeft")).toBe(4);
    expect(pressArrow(doc, 5, "ArrowLeft")).toBe(4);
    expect(pressArrow(doc, 8, "ArrowLeft")).toBe(7);
  });

  it("記号やインデントの中から→1回で本文先頭へ行く", () => {
    expect(pressArrow("前行\n- リスト項目", 3, "ArrowRight")).toBe(5);
    expect(pressArrow("前行\n- リスト項目", 4, "ArrowRight")).toBe(5);
    expect(pressArrow("- 項目\n  続き行", 5, "ArrowRight")).toBe(7);
    // 本文先頭からは通常通り1文字進みます。
    expect(pressArrow("前行\n- リスト項目", 5, "ArrowRight")).toBe(6);
  });

  it("前行末から→1回で次行の本文先頭へ行く", () => {
    // 続き行: "- aaa" の行末は5、続き行の本文先頭は8です。
    expect(pressArrow("- aaa\n  aaa", 5, "ArrowRight")).toBe(8);
    // リスト項目: 前行末は2、本文先頭は5です。
    expect(pressArrow("前行\n- 項目", 2, "ArrowRight")).toBe(5);
    expect(pressArrow("前行\n1. 番号", 2, "ArrowRight")).toBe(6);
    expect(pressArrow("前行\n- [ ] 未完", 2, "ArrowRight")).toBe(9);
    expect(pressArrow("前行\n    - 入れ子", 2, "ArrowRight")).toBe(9);
    // 通常行へは従来通り次行の行頭へ行きます。
    expect(pressArrow("前行\n本文", 2, "ArrowRight")).toBe(3);
  });

  it("先頭行のリストでは←で記号の中を進まず行頭に寄る", () => {
    expect(pressArrow("- 項目", 2, "ArrowLeft")).toBe(0);
    expect(pressArrow("- 項目", 0, "ArrowLeft")).toBe(0);
  });

  it("通常行の←は従来通り", () => {
    expect(pressArrow("前行\n本文", 3, "ArrowLeft")).toBe(2);
    expect(pressArrow("前行\n本文", 4, "ArrowLeft")).toBe(3);
  });
});
