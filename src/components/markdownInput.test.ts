import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import type { Command, EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import {
  continueList,
  findLinkUrlAt,
  indentList,
  isOpenableUrl,
  outdentList,
  parseListLine,
  toggleBold,
} from "./markdownInput";
import { markdownLivePreview } from "./markdownLivePreview";

/** コマンドを最小限のEditorView代わりで実行し、結果の本文とカーソルを返します。 */
function run(command: Command, doc: string, anchor: number, head = anchor) {
  let state = EditorState.create({
    doc,
    extensions: [markdownLivePreview()],
    selection: EditorSelection.range(anchor, head),
  });
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
    },
  } as unknown as EditorView;
  const handled = command(view);
  return {
    handled,
    doc: state.doc.toString(),
    anchor: state.selection.main.anchor,
    head: state.selection.main.head,
  };
}

describe("parseListLine", () => {
  it("箇条書き・番号リスト・チェックボックスを分解する", () => {
    expect(parseListLine("- 項目")).toMatchObject({ kind: "bullet", content: "項目" });
    expect(parseListLine("  3. 項目")).toMatchObject({
      kind: "ordered",
      number: 3,
      indent: "  ",
    });
    expect(parseListLine("- [x] 済み")).toMatchObject({ kind: "task", content: "済み" });
    expect(parseListLine("ただの本文")).toBeNull();
    expect(parseListLine("# 見出し")).toBeNull();
  });
});

describe("continueList（Enterでリスト継続）", () => {
  it("箇条書きは次の項目を挿入する", () => {
    const result = run(continueList, "- りんご", 5);
    expect(result.handled).toBe(true);
    expect(result.doc).toBe("- りんご\n- ");
    expect(result.anchor).toBe(result.doc.length);
  });

  it("番号リストは次の番号を振る", () => {
    expect(run(continueList, "1. 一つ目", 6).doc).toBe("1. 一つ目\n2. ");
    expect(run(continueList, "9) 九つ目", 6).doc).toBe("9) 九つ目\n10) ");
  });

  it("チェックボックスは未チェックで継続する", () => {
    expect(run(continueList, "- [x] 済んだ", 9).doc).toBe("- [x] 済んだ\n- [ ] ");
  });

  it("インデントを維持する", () => {
    expect(run(continueList, "  - 子項目", 7).doc).toBe("  - 子項目\n  - ");
  });

  it("空の項目でEnterすると記号を消してリストを終了する", () => {
    const result = run(continueList, "- 項目\n- ", 7);
    expect(result.doc).toBe("- 項目\n");
    expect(result.anchor).toBe(5);
  });

  it("インデントのある空項目では1段戻す", () => {
    const result = run(continueList, "    - ", 6);
    expect(result.doc).toBe("  - ");
    expect(result.anchor).toBe(4);
  });

  it("リスト行でなければ通常の改行に任せる", () => {
    expect(run(continueList, "本文", 2).handled).toBe(false);
    expect(run(continueList, "- 項目", 0).handled).toBe(false);
  });
});

describe("indentList / outdentList（Tab / Shift+Tab）", () => {
  it("リスト行をインデントする", () => {
    expect(run(indentList, "- 項目", 4).doc).toBe("  - 項目");
    expect(run(outdentList, "  - 項目", 6).doc).toBe("- 項目");
  });

  it("複数行選択をまとめてインデントする", () => {
    const doc = "- 一つ\n- 二つ";
    expect(run(indentList, doc, 0, doc.length).doc).toBe("  - 一つ\n  - 二つ");
  });

  it("リスト以外の行では従来挙動に任せる", () => {
    expect(run(indentList, "本文", 2).handled).toBe(false);
    expect(run(outdentList, "本文", 2).handled).toBe(false);
  });
});

describe("toggleBold（Ctrl+B）", () => {
  it("選択範囲を太字にして選択を維持する", () => {
    const result = run(toggleBold, "これは大事です", 3, 5);
    expect(result.doc).toBe("これは**大事**です");
    expect(result.anchor).toBe(5);
    expect(result.head).toBe(7);
  });

  it("既に太字の選択は外す", () => {
    expect(run(toggleBold, "これは**大事**です", 3, 9).doc).toBe("これは大事です");
    expect(run(toggleBold, "これは**大事**です", 5, 7).doc).toBe("これは大事です");
  });

  it("選択がなければ空の太字を入れてカーソルを中央に置く", () => {
    const result = run(toggleBold, "本文", 2);
    expect(result.doc).toBe("本文****");
    expect(result.anchor).toBe(4);
  });
});

describe("findLinkUrlAt（Ctrl+クリックの対象）", () => {
  function urlAt(doc: string, position: number) {
    const state = EditorState.create({ doc, extensions: [markdownLivePreview()] });
    return findLinkUrlAt(state, position);
  }

  it("MarkdownリンクのURLを返す", () => {
    const doc = "[公式](https://example.com/path) を見る";
    expect(urlAt(doc, 2)).toBe("https://example.com/path");
  });

  it("裸URLを返し、文末の句読点は含めない", () => {
    const doc = "詳細は https://example.com/a。";
    expect(urlAt(doc, 10)).toBe("https://example.com/a");
  });

  it("http/https以外は開かない", () => {
    expect(urlAt("[メモ](./other.md)", 2)).toBeNull();
    expect(urlAt("[実行](javascript:alert(1))", 2)).toBeNull();
    expect(isOpenableUrl("https://example.com")).toBe(true);
    expect(isOpenableUrl("file:///etc/passwd")).toBe(false);
    expect(isOpenableUrl("ただの文字列")).toBe(false);
  });

  it("リンクでない場所ではnullを返す", () => {
    expect(urlAt("ただの本文です", 3)).toBeNull();
  });
});
