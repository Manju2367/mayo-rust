import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import type { Command, EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import {
  continueList,
  findLinkUrlAt,
  indentList,
  insertListContinuation,
  isOpenableUrl,
  outdentList,
  parseListLine,
  removeListMarker,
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
    // 中に空白のない - [] 形式もチェックボックスとして継続します。
    expect(run(continueList, "- [] 項目", 7).doc).toBe("- [] 項目\n- [ ] ");
  });

  it("インデントを維持する", () => {
    expect(run(continueList, "    - 子項目", 9).doc).toBe("    - 子項目\n    - ");
  });

  it("空の項目でEnterすると記号を消してリストを終了する", () => {
    const result = run(continueList, "- 項目\n- ", 7);
    expect(result.doc).toBe("- 項目\n");
    expect(result.anchor).toBe(5);
  });

  it("インデントのある空項目では1段（4スペース）戻す", () => {
    const result = run(continueList, "        - ", 10);
    expect(result.doc).toBe("    - ");
    expect(result.anchor).toBe(6);
    // 1段だけの空項目では最上位の項目に戻ります。
    expect(run(continueList, "    - ", 6).doc).toBe("- ");
  });

  it("リスト行でなければ通常の改行に任せる", () => {
    expect(run(continueList, "本文", 2).handled).toBe(false);
    expect(run(continueList, "- 項目", 0).handled).toBe(false);
  });

  it("続き行でEnterすると親項目と同じ種類の次の項目を作る", () => {
    const bullet = "- 項目\n  続き";
    const result = run(continueList, bullet, bullet.length);
    expect(result.doc).toBe("- 項目\n  続き\n- ");
    expect(result.anchor).toBe(result.doc.length);
    // 番号リストは親の次の番号、チェックボックスは未チェックで継続します。
    const ordered = "2. 項目\n   続き";
    expect(run(continueList, ordered, ordered.length).doc).toBe("2. 項目\n   続き\n3. ");
    const task = "- [x] 済み\n      続き";
    expect(run(continueList, task, task.length).doc).toBe("- [x] 済み\n      続き\n- [ ] ");
    const emptyTask = "- [] 項目\n     続き";
    expect(run(continueList, emptyTask, emptyTask.length).doc).toBe("- [] 項目\n     続き\n- [ ] ");
  });

  it("入れ子の続き行では段を維持し、複数行の続き行でも次の項目を作る", () => {
    const nested = "- 親\n    - 子\n      子の続き\n      もう一行";
    expect(run(continueList, nested, nested.length).doc).toBe(`${nested}\n    - `);
    // 入れ子を挟んだ親の続き行では、親の段の次の項目になります。
    const parentContinuation = "- 親\n    - 子\n  親の続き";
    expect(run(continueList, parentContinuation, parentContinuation.length).doc).toBe(
      "- 親\n    - 子\n  親の続き\n- ",
    );
  });

  it("続き行の途中では残りを次の項目へ送る", () => {
    const doc = "- 項目\n  前半後半";
    const result = run(continueList, doc, doc.indexOf("後半"));
    expect(result.doc).toBe("- 項目\n  前半\n- 後半");
    expect(result.anchor).toBe("- 項目\n  前半\n- ".length);
  });

  it("空の続き行でEnterすると、インデントを消して普通の空行に戻る", () => {
    const doc = "- 項目\n  ";
    const result = run(continueList, doc, doc.length);
    expect(result.doc).toBe("- 項目\n");
    expect(result.anchor).toBe(result.doc.length);
    // 番号・チェックボックス・入れ子でも、リスト項目にはせず空行に戻ります。
    const ordered = "1. 項目\n   ";
    expect(run(continueList, ordered, ordered.length).doc).toBe("1. 項目\n");
    const task = "- [ ] 項目\n      ";
    expect(run(continueList, task, task.length).doc).toBe("- [ ] 項目\n");
    const nested = "- 親\n    - 子\n      ";
    const nestedResult = run(continueList, nested, nested.length);
    expect(nestedResult.doc).toBe("- 親\n    - 子\n");
    expect(nestedResult.anchor).toBe(nestedResult.doc.length);
  });

  it("タブで字下げした行は続き行として扱わない", () => {
    // 箇条書きの下でタブを2回打った行は、文字数が本文開始位置と
    // 一致しても続き行ではありません（表示でタブが隠れるのを防ぎます）。
    const doc = "- 項目\n\t\t";
    expect(run(continueList, doc, doc.length).handled).toBe(false);
    expect(run(insertListContinuation, "- 項目\n\t\t字下げ", 10).doc).toBe("- 項目\n\t\t字下げ\n");
  });

  it("続き行でない字下げ行やインデント内では通常の改行に任せる", () => {
    const plain = "    ただの字下げ";
    expect(run(continueList, plain, plain.length).handled).toBe(false);
    // 空行を挟んだ字下げ行は続き行ではありません。
    const separated = "- 項目\n\n  字下げ";
    expect(run(continueList, separated, separated.length).handled).toBe(false);
    // カーソルが続き行のインデント内にある場合も任せます。
    expect(run(continueList, "- 項目\n  続き", 6).handled).toBe(false);
  });
});

describe("indentList / outdentList（Tab / Shift+Tab）", () => {
  it("リスト行を4スペース単位でインデントする", () => {
    expect(run(indentList, "- 項目", 4).doc).toBe("    - 項目");
    expect(run(outdentList, "    - 項目", 8).doc).toBe("- 項目");
  });

  it("複数行選択をまとめてインデントする", () => {
    const doc = "- 一つ\n- 二つ";
    expect(run(indentList, doc, 0, doc.length).doc).toBe("    - 一つ\n    - 二つ");
    const indented = "    - 一つ\n    - 二つ";
    expect(run(outdentList, indented, 0, indented.length).doc).toBe(doc);
  });

  it("リスト以外の行では従来挙動に任せる", () => {
    expect(run(indentList, "本文", 2).handled).toBe(false);
    expect(run(outdentList, "本文", 2).handled).toBe(false);
  });
});

describe("insertListContinuation（Shift+Enterで続き行）", () => {
  it("記号の種類ごとに本文開始位置へ揃えたスペースを入れる", () => {
    expect(run(insertListContinuation, "- 項目", 4).doc).toBe("- 項目\n  ");
    expect(run(insertListContinuation, "1. 項目", 5).doc).toBe("1. 項目\n   ");
    expect(run(insertListContinuation, "10. 項目", 6).doc).toBe("10. 項目\n    ");
    expect(run(insertListContinuation, "- [ ] 項目", 8).doc).toBe("- [ ] 項目\n      ");
    expect(run(insertListContinuation, "- [] 項目", 7).doc).toBe("- [] 項目\n     ");
  });

  it("入れ子の項目ではインデント込みで揃える", () => {
    const doc = "    - 子項目";
    const result = run(insertListContinuation, doc, doc.length);
    expect(result.doc).toBe("    - 子項目\n      ");
    expect(result.anchor).toBe(result.doc.length);
  });

  it("続き行からもう一度Shift+Enterしても同じインデントを引き継ぐ", () => {
    const doc = "1. 項目\n   続き";
    expect(run(insertListContinuation, doc, doc.length).doc).toBe("1. 項目\n   続き\n   ");
  });

  it("本文の途中で押すと、残りを続き行へ送る", () => {
    expect(run(insertListContinuation, "- 前半後半", 4).doc).toBe("- 前半\n  後半");
  });

  it("リスト以外では通常の改行だけを入れる", () => {
    expect(run(insertListContinuation, "本文", 2).doc).toBe("本文\n");
    expect(run(insertListContinuation, "    ただの字下げ", 10).doc).toBe("    ただの字下げ\n");
  });
});

describe("removeListMarker（Backspaceでリスト解除）", () => {
  it("空項目で記号だけ消して通常行にする", () => {
    const result = run(removeListMarker, "- 項目\n- ", 7);
    expect(result.handled).toBe(true);
    expect(result.doc).toBe("- 項目\n");
    expect(result.anchor).toBe(5);
  });

  it("本文があっても本文先頭なら解除する", () => {
    const result = run(removeListMarker, "- 項目", 2);
    expect(result.doc).toBe("項目");
    expect(result.anchor).toBe(0);
  });

  it("番号リストとチェックボックスも解除し、インデントは残す", () => {
    expect(run(removeListMarker, "    3. 項目", 7).doc).toBe("    項目");
    expect(run(removeListMarker, "- [x] 済み", 6).doc).toBe("済み");
    expect(run(removeListMarker, "- [] 済み", 5).doc).toBe("済み");
  });

  it("本文先頭でなければ通常の削除に任せる", () => {
    expect(run(removeListMarker, "- 項目", 4).handled).toBe(false);
    expect(run(removeListMarker, "- 項目", 0).handled).toBe(false);
    expect(run(removeListMarker, "本文", 0).handled).toBe(false);
    // 選択範囲があるときも通常の削除です。
    expect(run(removeListMarker, "- 項目", 2, 4).handled).toBe(false);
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
