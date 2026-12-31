import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { history, undo } from "@codemirror/commands";
import type { Command, EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import {
  continueList,
  indentList,
  insertListContinuation,
  outdentList,
  removeListMarker,
  toggleBold,
} from "./markdownInput";
import { findLinkUrlAt } from "./markdownLink";
import { analyzeListLines, isOpenableUrl, parseListLine } from "./markdownShared";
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

/** 本文変更を1回当て、結果の本文を返します。削除・挿入などの通常編集の確認用です。 */
function edit(doc: string, from: number, to: number, insert: string, userEvent?: string): string {
  const state = EditorState.create({ doc, extensions: [markdownLivePreview()] });
  return state
    .update({ changes: { from, to, insert }, ...(userEvent ? { userEvent } : {}) })
    .state.doc.toString();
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

describe("analyzeListLines（対象記法外の生テキスト統一）", () => {
  const listKinds = (doc: string) =>
    analyzeListLines(EditorState.create({ doc }).doc).map((line) => line.list?.kind ?? null);

  it("引用内リストはリスト項目にしない", () => {
    for (const doc of ["> - [] 項目", "> - 項目", "> 1. 項目"]) {
      expect(listKinds(doc)).toEqual([null]);
      expect(run(continueList, doc, doc.length).handled).toBe(false);
    }
  });

  it("親のない深い字下げはリスト項目にしない", () => {
    for (const doc of ["    - 項目", "\t- 項目", "    1. 項目", "    - [ ] 項目"]) {
      expect(listKinds(doc)).toEqual([null]);
      expect(run(continueList, doc, doc.length).handled).toBe(false);
    }
    // 親項目や空行を挟んだ親文脈がある入れ子は従来通りです。
    expect(listKinds("- 親\n    - 子")).toEqual(["bullet", "bullet"]);
    expect(listKinds("- 親\n\n    - 子")).toEqual(["bullet", null, "bullet"]);
  });

  it("段落直後の番号リストは1から始まる場合だけリスト項目にする", () => {
    expect(listKinds("文章\n2. 項目\n3. 次")).toEqual([null, null, null]);
    expect(run(continueList, "文章\n2. 項目", "文章\n2. 項目".length).handled).toBe(false);
    expect(listKinds("文章\n1. 項目")).toEqual([null, "ordered"]);
    expect(listKinds("# 見出し\n2. 項目")).toEqual([null, "ordered"]);
    expect(listKinds("文章\n\n2. 項目")).toEqual([null, null, "ordered"]);
  });

  it("フェンス／HTMLブロック内のリスト行はリスト項目にしない", () => {
    for (const doc of [
      "```\n1. a\n3. b\n```",
      "```\n- 項目\n```",
      "~~~\n- 項目\n~~~",
      "<div>\n- 項目\n</div>",
      " <div>\n- 項目",
      "<div>\n1. a\n3. b\n</div>",
    ]) {
      expect(listKinds(doc).every((kind) => kind === null)).toBe(true);
      expect(run(continueList, doc, doc.length).handled).toBe(false);
    }
    // ブロックの後ろのリストは従来通りです。
    expect(listKinds("```\n- a\n```\n- b")).toEqual([null, null, null, "bullet"]);
    expect(listKinds("<div>\n- a\n\n- b")).toEqual([null, null, null, "bullet"]);
  });

  it("フェンス内の番号は編集しても振り直さない", () => {
    const doc = "```\n1. a\n3. b\n```";
    const at = doc.indexOf("b");
    expect(edit(doc, at, at, "x")).toBe("```\n1. a\n3. xb\n```");
    const html = "<div>\n1. a\n3. b\n</div>";
    const htmlAt = html.indexOf("b");
    expect(edit(html, htmlAt, htmlAt, "x")).toBe("<div>\n1. a\n3. xb\n</div>");
  });

  it("段を飛ばした深い字下げはリスト項目にしない", () => {
    expect(listKinds("- 親\n        - 子")).toEqual(["bullet", null]);
    expect(listKinds("- 親\n\n        - 子")).toEqual(["bullet", null, null]);
    expect(listKinds("- 親\n      - 子")).toEqual(["bullet", null]);
    expect(listKinds("- [ ] 親\n      - 子")).toEqual(["task", null]);
    expect(listKinds("- 親\n\t\t- 子")).toEqual(["bullet", null]);
    // 段に合った入れ子は従来通りで、深い行の後ろでも判定できます。
    expect(listKinds("- 親\n     - 子")).toEqual(["bullet", "bullet"]);
    expect(listKinds("- 親\n        - 子\n    - 孫")).toEqual(["bullet", null, "bullet"]);
    const doc = "- 親\n        - 子";
    expect(run(continueList, doc, doc.length).handled).toBe(false);
    expect(run(removeListMarker, doc, doc.indexOf("子")).handled).toBe(false);
  });

  it("箇条書き直後の番号は1から始まる場合だけリスト項目にする", () => {
    expect(listKinds("- 項目\n2. 次")).toEqual(["bullet", null]);
    expect(listKinds("1. a\n- b\n2. c")).toEqual(["ordered", "bullet", null]);
    expect(listKinds("- 項目\n1. 次")).toEqual(["bullet", "ordered"]);
    expect(listKinds("- 項目\n\n2. 次")).toEqual(["bullet", null, "ordered"]);
    expect(listKinds("- 親\n    2. 子")).toEqual(["bullet", null]);
    expect(listKinds("- 親\n\n    2. 子")).toEqual(["bullet", null, "ordered"]);
    // 番号リストの入れ子は、開始番号が1でなくてもリスト項目です。
    expect(listKinds("1. 親\n    2. 子")).toEqual(["ordered", "ordered"]);
    const doc = "- 項目\n2. 次";
    expect(run(continueList, doc, doc.length).handled).toBe(false);
  });

  it("2スペース字下げの入れ子はリスト項目にする", () => {
    expect(listKinds("- 親\n  - 子\n    - 孫")).toEqual(["bullet", "bullet", "bullet"]);
    expect(listKinds("1. 親\n  - 子")).toEqual(["ordered", "bullet"]);
    expect(listKinds("- [ ] 親\n  - [ ] 子")).toEqual(["task", "task"]);
    // 番号リスト同士は本文位置（3スペース）まで字下げしないと兄弟です。
    expect(listKinds("1. 親\n   1. 子")).toEqual(["ordered", "ordered"]);
    const analyzed = analyzeListLines(EditorState.create({ doc: "- 親\n  - 子\n    - 孫" }).doc);
    expect(analyzed.map((line) => line.level)).toEqual([0, 1, 2]);
    // 従来の4スペース字下げでも、段数は構造通りに判定します。
    const legacy = analyzeListLines(
      EditorState.create({ doc: "- 親\n    - 子\n        - 孫" }).doc,
    );
    expect(legacy.map((line) => line.level)).toEqual([0, 1, 2]);
  });

  it("通常行を挟んだ入れ子はリスト項目にする", () => {
    expect(listKinds("- 親\n通常行\n    - 子")).toEqual(["bullet", null, "bullet"]);
    const doc = "- 親\n通常行\n    - 子";
    expect(run(continueList, doc, doc.length).doc).toBe("- 親\n通常行\n    - 子\n    - ");
    // 親の続き行も、入れ子の後ろで判定できます。
    const analyzed = analyzeListLines(
      EditorState.create({ doc: "- 親\n通常行\n    - 子\n  親の続き" }).doc,
    );
    expect(analyzed[3].continuation?.parentLineNumber).toBe(1);
  });

  it("10桁以上の番号と区切り線はリスト項目にしない", () => {
    expect(listKinds("1234567890. 項目")).toEqual([null]);
    expect(listKinds("123456789. 項目")).toEqual(["ordered"]);
    expect(parseListLine("1234567890. 項目")).toBeNull();
    expect(listKinds("- - -")).toEqual([null]);
    expect(run(continueList, "- - -", 5).handled).toBe(false);
    expect(run(removeListMarker, "- - -", 2).handled).toBe(false);
  });

  it("リスト項目の中のフェンスでは文脈を閉じず、後ろの続き行を判定する", () => {
    const doc = "- 親\n  ```\n  code\n  ```\n  続き";
    const analyzed = analyzeListLines(EditorState.create({ doc }).doc);
    expect(analyzed.map((line) => line.continuation !== null)).toEqual([
      false,
      false,
      false,
      false,
      true,
    ]);
    expect(run(continueList, doc, doc.length).doc).toBe(`${doc}\n- `);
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
    const doc = "- 親\n    - 子項目";
    expect(run(continueList, doc, doc.length).doc).toBe("- 親\n    - 子項目\n    - ");
  });

  it("空の項目でEnterすると記号を消してリストを終了する", () => {
    const result = run(continueList, "- 項目\n- ", 7);
    expect(result.doc).toBe("- 項目\n");
    expect(result.anchor).toBe(5);
  });

  it("インデントのある空項目では1段（2スペース）戻す", () => {
    const doc = "- 親\n  - 子\n    - ";
    const result = run(continueList, doc, doc.length);
    expect(result.doc).toBe("- 親\n  - 子\n  - ");
    expect(result.anchor).toBe(result.doc.length);
    // 1段だけの空項目では最上位の項目に戻ります。
    const oneLevel = "- 親\n  - ";
    expect(run(continueList, oneLevel, oneLevel.length).doc).toBe("- 親\n- ");
    // 従来の4スペース字下げでも、親の段まで一気に戻ります。
    const legacy = "- 親\n    - ";
    expect(run(continueList, legacy, legacy.length).doc).toBe("- 親\n- ");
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

  it("追加段の続き行でEnterすると1段下の項目を作る", () => {
    const bullet = "- 親\n    続き";
    expect(run(continueList, bullet, bullet.length).doc).toBe("- 親\n    続き\n  - ");
    // 番号リスト同士では本文位置に揃え、兄弟にしません。
    const ordered = "1. 親\n     続き";
    expect(run(continueList, ordered, ordered.length).doc).toBe("1. 親\n     続き\n   2. ");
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

  it("空の続き行の後ろの続き行でもEnterで次の項目を作る", () => {
    // 表示側では空の続き行の後ろも続き行として装飾されるため、
    // 入力側も同じ判定で扱います。
    const doc = "- 項目\n  \n  続き";
    expect(run(continueList, doc, doc.length).doc).toBe("- 項目\n  \n  続き\n- ");
  });

  it("文脈が閉じた項目の本文位置に合わせた行は続き行にしない", () => {
    // 続き行でない字下げ行を挟むと、リストの文脈は閉じます。
    const plain = "- 項目\n   字下げ\n  続きのつもり";
    expect(run(continueList, plain, plain.length).handled).toBe(false);
    // 親項目の続き行が来ると入れ子項目の文脈は閉じますが、
    // 深い字下げ行は親項目の追加段の続き行として扱います。
    const closedChild = "- 親\n    - 子\n  親の続き\n      子の続きのつもり";
    expect(run(continueList, closedChild, closedChild.length).doc).toBe(
      "- 親\n    - 子\n  親の続き\n      子の続きのつもり\n    - ",
    );
    // 別種類の項目が挟まると、前の番号リストの文脈は閉じます。
    const otherKind = "1. 項目\n- 箇条\n   続きのつもり";
    expect(run(continueList, otherKind, otherKind.length).handled).toBe(false);
  });
});

describe("indentList / outdentList（Tab / Shift+Tab）", () => {
  it("リスト行を2スペース単位でインデントする", () => {
    expect(run(indentList, "- 項目", 4).doc).toBe("  - 項目");
    const nested = "- 親\n  - 項目";
    expect(run(outdentList, nested, nested.length).doc).toBe("- 親\n- 項目");
    // 従来の4スペース字下げは、Shift+Tabで親の段まで戻ります。
    const legacy = "- 親\n    - 項目";
    expect(run(outdentList, legacy, legacy.length).doc).toBe("- 親\n- 項目");
    // 番号リスト同士の入れ子だけは本文位置（3スペース）に揃えます。
    const ordered = "1. 親\n2. 子";
    const orderedNested = run(indentList, ordered, ordered.indexOf("子"));
    expect(orderedNested.doc).toBe("1. 親\n   2. 子");
    expect(run(outdentList, orderedNested.doc, orderedNested.doc.indexOf("子")).doc).toBe(
      "1. 親\n2. 子",
    );
  });

  it("複数行選択をまとめてインデントする", () => {
    const doc = "- 一つ\n- 二つ";
    expect(run(indentList, doc, 0, doc.length).doc).toBe("  - 一つ\n  - 二つ");
    const indented = "  - 一つ\n  - 二つ";
    expect(run(outdentList, indented, 0, indented.length).doc).toBe(doc);
  });

  it("リスト以外の行では従来挙動に任せる", () => {
    expect(run(indentList, "本文", 2).handled).toBe(false);
    expect(run(outdentList, "本文", 2).handled).toBe(false);
  });

  it("リスト直下の行頭でTabするとタブ文字ではなく続き行インデントを入れる", () => {
    const bullet = "- 項目\n";
    const result = run(indentList, bullet, bullet.length);
    expect(result.handled).toBe(true);
    expect(result.doc).toBe("- 項目\n  ");
    expect(result.anchor).toBe(result.doc.length);
    // 記号の種類ごとに本文開始位置へ揃えます。
    const ordered = "1. 項目\n";
    expect(run(indentList, ordered, ordered.length).doc).toBe("1. 項目\n   ");
    const task = "- [ ] 項目\n";
    expect(run(indentList, task, task.length).doc).toBe("- [ ] 項目\n      ");
    // 入れ子の直下では入れ子の本文位置、続き行の直下では同じ続き行位置です。
    const nested = "- 親\n    - 子\n";
    expect(run(indentList, nested, nested.length).doc).toBe("- 親\n    - 子\n      ");
    const continuation = "- 項目\n  続き\n";
    expect(run(indentList, continuation, continuation.length).doc).toBe("- 項目\n  続き\n  ");
    // 入れ子を挟んだ親の続き行の直下では、親の本文位置に揃えます。
    const parentContinuation = "- 親\n    - 子\n  親の続き\n";
    expect(run(indentList, parentContinuation, parentContinuation.length).doc).toBe(
      "- 親\n    - 子\n  親の続き\n  ",
    );
    // 文字のある行でも、行頭なら続き行インデントを入れて続き行にします。
    const text = "- 項目\n本文";
    const textResult = run(indentList, text, text.indexOf("本文"));
    expect(textResult.doc).toBe("- 項目\n  本文");
    expect(textResult.anchor).toBe(textResult.doc.indexOf("本文"));
  });

  it("リスト直下でTabをもう一度押すと、その行だけがさらに1段深くなる", () => {
    const first = run(indentList, "- 項目\n", "- 項目\n".length);
    const second = run(indentList, first.doc, first.anchor);
    expect(second.doc).toBe("- 項目\n    ");
    expect(second.anchor).toBe(second.doc.length);
  });

  it("リスト直下でない行頭や行の途中では従来のタブ文字に任せる", () => {
    const plain = "本文\n";
    expect(run(indentList, plain, plain.length).handled).toBe(false);
    // 空行を挟んだ行は続き行にならないため対象外です。
    const separated = "- 項目\n\n";
    expect(run(indentList, separated, separated.length).handled).toBe(false);
    // 行の途中では対象外です。
    const middle = "- 項目\n本文";
    expect(run(indentList, middle, middle.indexOf("本文") + 1).handled).toBe(false);
    // 既に字下げされていて続き行でない行も対象外です。
    const indented = "- 項目\n   字下げ";
    expect(run(indentList, indented, indented.indexOf("   字下げ")).handled).toBe(false);
  });

  it("続き行でTab / Shift+Tabするとその行だけが増減し、項目行は動かない", () => {
    const doc = "- 一つ\n  続き\n  もう一行\n- 二つ";
    const expected = "- 一つ\n    続き\n  もう一行\n- 二つ";
    const indented = run(indentList, doc, doc.indexOf("続き"));
    expect(indented.doc).toBe(expected);
    expect(indented.anchor).toBe(expected.indexOf("続き"));
    // Shift+Tabでその行だけ元に戻ります。
    const outdented = run(outdentList, expected, expected.indexOf("続き"));
    expect(outdented.doc).toBe(doc);
    expect(outdented.anchor).toBe(doc.indexOf("続き"));
    // 追加段がない続き行をShift+Tabすると平文に戻ります。
    expect(run(outdentList, doc, doc.indexOf("続き")).doc).toBe("- 一つ\n続き\n  もう一行\n- 二つ");
    // 項目行で押したときは項目全体が動きます。
    expect(run(indentList, doc, doc.indexOf("一つ")).doc).toBe(
      "  - 一つ\n    続き\n    もう一行\n- 二つ",
    );
  });

  it("入れ子を含む項目全体は項目行で動き、子の続き行ではその行だけが動く", () => {
    const parent = "- 親\n  - 子\n  親の続き\n- 兄弟";
    expect(run(indentList, parent, parent.indexOf("親")).doc).toBe(
      "  - 親\n    - 子\n    親の続き\n- 兄弟",
    );
    expect(run(indentList, parent, parent.indexOf("親の続き")).doc).toBe(
      "- 親\n  - 子\n    親の続き\n- 兄弟",
    );
    const child = "- 親\n  - 子\n    子の続き\n  親の続き";
    expect(run(indentList, child, child.indexOf("子の続き")).doc).toBe(
      "- 親\n  - 子\n      子の続き\n  親の続き",
    );
    // 子の続き行をShift+Tabすると親の続き行位置まで戻ります。
    expect(run(outdentList, child, child.indexOf("子の続き")).doc).toBe(
      "- 親\n  - 子\n  子の続き\n  親の続き",
    );
  });

  it("空の続き行でTabするとその行だけが深くなる", () => {
    const empty = "- 項目\n  ";
    const result = run(indentList, empty, empty.length);
    expect(result.doc).toBe("- 項目\n    ");
    expect(result.anchor).toBe(result.doc.length);
    // Shift+Tabで平文の空行に戻り、タブ文字は入りません。
    const outdented = run(outdentList, empty, empty.length);
    expect(outdented.handled).toBe(true);
    expect(outdented.doc).toBe("- 項目\n");
  });

  it("続き行を複数選択してTab / Shift+Tabすると選択行それぞれが1段増減する", () => {
    const doc = "- 項目\n  一行目\n  二行目\n- 次";
    const from = doc.indexOf("一行目");
    const to = doc.indexOf("二行目") + 3;
    const indented = run(indentList, doc, from, to);
    expect(indented.doc).toBe("- 項目\n    一行目\n    二行目\n- 次");
    expect(indented.doc).not.toContain("\t");
    const outdented = run(
      outdentList,
      indented.doc,
      indented.doc.indexOf("一行目"),
      indented.doc.indexOf("二行目") + 3,
    );
    expect(outdented.doc).toBe(doc);
    // 選択が次の行頭で終わる場合は、その行を含めません。
    const lineStart = doc.indexOf("- 次");
    expect(run(indentList, doc, from, lineStart).doc).toBe(indented.doc);
  });

  it("複数行選択に項目行が含まれれば項目全体が動き、通常行も1段で増減する", () => {
    const doc = "- 一つ\n  続き\n- 二つ\n本文";
    // 項目行だけを選択範囲に入れても、続き行まで含めて動きます。
    const itemOnly = run(indentList, doc, 0, doc.indexOf("続き"));
    expect(itemOnly.doc).toBe("  - 一つ\n    続き\n- 二つ\n本文");
    // リストと通常行の混在でも、タブ文字ではなく1段分で揃えます。
    const mixed = run(indentList, doc, doc.indexOf("二つ"), doc.length);
    expect(mixed.doc).toBe("- 一つ\n  続き\n  - 二つ\n  本文");
    expect(mixed.doc).not.toContain("\t");
    const outdented = run(outdentList, mixed.doc, mixed.doc.indexOf("二つ"), mixed.doc.length);
    expect(outdented.doc).toBe(doc);
    // 通常行だけの複数行選択も1段分で増減します。
    const plain = "一つ\n二つ";
    expect(run(indentList, plain, 0, plain.length).doc).toBe("  一つ\n  二つ");
    expect(run(outdentList, "  一つ\n  二つ", 0, 9).doc).toBe(plain);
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
    const doc = "- 親\n    - 子項目";
    const result = run(insertListContinuation, doc, doc.length);
    expect(result.doc).toBe("- 親\n    - 子項目\n      ");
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
    const nested = "- 親\n    1. 項目";
    expect(run(removeListMarker, nested, nested.length - 2).doc).toBe("- 親\n    項目");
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

  it("項目を解除すると、その項目の続き行は全部平文に戻る", () => {
    const doc = "- 項目\n  続き\n  もう一行\n- 次";
    const result = run(removeListMarker, doc, doc.indexOf("項目"));
    expect(result.doc).toBe("項目\n続き\nもう一行\n- 次");
    expect(result.anchor).toBe(0);
    // 入れ子を挟んだ親の続き行も平文に戻り、入れ子自体は残ります。
    const nested = "- 親\n    - 子\n  親の続き";
    expect(run(removeListMarker, nested, nested.indexOf("親")).doc).toBe("親\n    - 子\n親の続き");
    // 番号リストでも同じで、後続の項目は平文を挟んだ別のリストとして
    // 開始番号を維持します。
    const ordered = "1. 一つ\n2. 二つ\n   続き\n3. 三つ";
    expect(run(removeListMarker, ordered, ordered.indexOf("二つ")).doc).toBe(
      "1. 一つ\n二つ\n続き\n3. 三つ",
    );
  });

  it("続き行の本文先頭でBackspaceすると、その行以降の続き行が平文に戻る", () => {
    const doc = "- 項目\n  一行目\n  二行目\n  三行目";
    const result = run(removeListMarker, doc, doc.indexOf("二行目"));
    expect(result.handled).toBe(true);
    expect(result.doc).toBe("- 項目\n  一行目\n二行目\n三行目");
    expect(result.anchor).toBe(result.doc.indexOf("二行目"));
    // 入れ子の続き行は対象外で、親の続き行だけが平文に戻ります。
    const nested = "- 親\n    - 子\n      子の続き\n  親の続き1\n  親の続き2";
    expect(run(removeListMarker, nested, nested.indexOf("親の続き1")).doc).toBe(
      "- 親\n    - 子\n      子の続き\n親の続き1\n親の続き2",
    );
    // 空の続き行でも、その行以降が平文に戻ります。
    const empty = "- 項目\n  \n  続き";
    const emptyResult = run(removeListMarker, empty, empty.indexOf("\n  続き"));
    expect(emptyResult.doc).toBe("- 項目\n\n続き");
  });

  it("続き行の本文先頭でなければ通常の削除に任せる", () => {
    const doc = "- 項目\n  続き";
    expect(run(removeListMarker, doc, doc.indexOf("続き") + 1).handled).toBe(false);
    // 続き行インデントの中でも通常の削除です。
    expect(run(removeListMarker, doc, doc.indexOf("  続き") + 1).handled).toBe(false);
  });
});

describe("番号リストの再ナンバリング", () => {
  it("Enterで項目を挿入すると後続を振り直し、開始番号は維持する", () => {
    const doc = "1. 一つ\n2. 二つ";
    expect(run(continueList, doc, doc.indexOf("\n")).doc).toBe("1. 一つ\n2. \n3. 二つ");
    const started = "5. 五つ\n9. 九つ";
    expect(run(continueList, started, started.indexOf("\n")).doc).toBe("5. 五つ\n6. \n7. 九つ");
    // 桁数が増える項目では、続き行のインデントも合わせて増えます。
    const digits = "8. 八つ\n9. 九つ\n   続き";
    expect(run(continueList, digits, digits.indexOf("\n")).doc).toBe(
      "8. 八つ\n9. \n10. 九つ\n    続き",
    );
  });

  it("項目の削除・挿入でも振り直し、先頭を消したら新しい開始番号を維持する", () => {
    const doc = "1. 一つ\n2. 二つ\n3. 三つ";
    expect(edit(doc, doc.indexOf("2."), doc.indexOf("3."), "")).toBe("1. 一つ\n2. 三つ");
    expect(edit(doc, 0, doc.indexOf("2."), "")).toBe("2. 二つ\n3. 三つ");
    const inserted = "1. 一つ\n2. 二つ";
    expect(edit(inserted, inserted.indexOf("2."), inserted.indexOf("2."), "9. 割り込み\n")).toBe(
      "1. 一つ\n2. 割り込み\n3. 二つ",
    );
  });

  it("通常行や別種類のリストを挟んだら別のリストとして開始番号を維持する", () => {
    const plain = "1. 一つ\n\n9. 九つ\n99. 次";
    expect(edit(plain, plain.length, plain.length, "x")).toBe("1. 一つ\n\n9. 九つ\n10. 次x");
    // 箇条書き・チェックボックスの直後の番号は、1から始まらないと
    // リストとして成立しないため、生テキストとして触りません。
    const bullet = "1. 一つ\n- 箇条\n9. 九つ\n99. 次";
    expect(edit(bullet, bullet.length, bullet.length, "x")).toBe(
      "1. 一つ\n- 箇条\n9. 九つ\n99. 次x",
    );
    const task = "1. 一つ\n- [ ] 未完\n9. 九つ\n99. 次";
    expect(edit(task, task.length, task.length, "x")).toBe("1. 一つ\n- [ ] 未完\n9. 九つ\n99. 次x");
    // 空行を挟めば別の番号リストとして成立し、開始番号を維持して連番に直します。
    const separated = "1. 一つ\n- 箇条\n\n9. 九つ\n99. 次";
    expect(edit(separated, separated.length, separated.length, "x")).toBe(
      "1. 一つ\n- 箇条\n\n9. 九つ\n10. 次x",
    );
    // 空行を消して2つのリストがつながったら、後ろも振り直します。
    const merged = "1. 一つ\n\n9. 二つ";
    const blankAt = merged.indexOf("\n\n");
    expect(edit(merged, blankAt, blankAt + 1, "")).toBe("1. 一つ\n2. 二つ");
    // 空行を入れて分かれたら、後ろは開始番号を維持して連番に直します。
    const split = "1. 一つ\n2. 二つ\n9. 三つ";
    const lineEnd = split.indexOf("\n");
    expect(edit(split, lineEnd, lineEnd, "\n")).toBe("1. 一つ\n\n2. 二つ\n3. 三つ");
  });

  it("続き行と入れ子を挟んでも同じ段の連続として振り直す", () => {
    const doc = "1. 一つ\n   続き\n    - 子\n9. 二つ";
    const lineEnd = doc.indexOf("\n");
    expect(edit(doc, lineEnd, lineEnd, "x")).toBe("1. 一つx\n   続き\n    - 子\n2. 二つ");
  });

  it("入れ子の番号リストは親ごとに別々に振り直す", () => {
    const nested = "1. 一つ\n    1. 子\n    9. 子2\n9. 二つ";
    const nestedEnd = nested.indexOf("\n");
    expect(edit(nested, nestedEnd, nestedEnd, "x")).toBe(
      "1. 一つx\n    1. 子\n    2. 子2\n2. 二つ",
    );
    // 親項目が違う入れ子同士は別のリストとして、それぞれ振り直します。
    const parents = "- 親1\n    1. 子\n    9. 子2\n- 親2\n    1. 子\n    9. 子2";
    const parentsEnd = parents.indexOf("\n");
    expect(edit(parents, parentsEnd, parentsEnd, "x")).toBe(
      "- 親1x\n    1. 子\n    2. 子2\n- 親2\n    1. 子\n    2. 子2",
    );
    // 親項目の続き行を挟んだ入れ子は、文脈が閉じた別のリストです。
    const closed = "- 親\n    1. 子\n  親の続き\n    9. 子2\n    99. 子3";
    const closedEnd = closed.indexOf("\n");
    expect(edit(closed, closedEnd, closedEnd, "x")).toBe(
      "- 親x\n    1. 子\n  親の続き\n    9. 子2\n    10. 子3",
    );
  });

  it("インデント変更で段を移ったら、移った先と元の段の両方を振り直す", () => {
    const doc = "1. 一つ\n2. 二つ\n3. 三つ";
    // 子になった項目は新しいリストとして開始番号を維持し、
    // 元の段に残った項目は連番に直ります。
    expect(run(indentList, doc, doc.indexOf("二つ")).doc).toBe("1. 一つ\n   2. 二つ\n2. 三つ");
    const child = "1. 一つ\n   1. 子\n2. 二つ";
    expect(run(outdentList, child, child.indexOf("子")).doc).toBe("1. 一つ\n2. 子\n3. 二つ");
    // 続き行でShift+Tabしても項目は段を移らず、その行だけが戻ります。
    const continuation = "1. 一つ\n   1. 子\n      子の続き\n2. 二つ";
    expect(run(outdentList, continuation, continuation.indexOf("子の続き")).doc).toBe(
      "1. 一つ\n   1. 子\n   子の続き\n2. 二つ",
    );
    // 空項目でEnterして1段戻った場合も、戻った段で振り直します。
    const empty = "1. 一つ\n   1. 子\n   2. \n2. 二つ";
    expect(run(continueList, empty, empty.indexOf("\n2. 二つ")).doc).toBe(
      "1. 一つ\n   1. 子\n2. \n3. 二つ",
    );
  });

  it("区切り文字が変わると別のリストとして開始番号を維持し、桁数は保つ", () => {
    const delimiter = "1. 一つ\n9) 二つ";
    const delimiterEnd = delimiter.indexOf("\n");
    expect(edit(delimiter, delimiterEnd, delimiterEnd, "x")).toBe("1. 一つx\n9) 二つ");
    // 同じ区切り文字同士は1つのリストとして振り直します。
    const sameDelimiter = "1) 一つ\n9) 二つ\n5. 三つ\n9. 四つ";
    const sameDelimiterEnd = sameDelimiter.indexOf("\n");
    expect(edit(sameDelimiter, sameDelimiterEnd, sameDelimiterEnd, "x")).toBe(
      "1) 一つx\n2) 二つ\n5. 三つ\n6. 四つ",
    );
    const leadingZero = "01. 一つ\n09. 二つ\n    続き";
    const leadingZeroEnd = leadingZero.indexOf("\n");
    expect(edit(leadingZero, leadingZeroEnd, leadingZeroEnd, "x")).toBe(
      "01. 一つx\n02. 二つ\n    続き",
    );
  });

  it("リストに触れていない編集では離れたリストを書き換えない", () => {
    const distant = "1. 一つ\n9. 二つ\n\n本文";
    expect(edit(distant, distant.length, distant.length, "x")).toBe("1. 一つ\n9. 二つ\n\n本文x");
    const intro = "導入\n1. 一つ\n9. 二つ";
    const introEnd = intro.indexOf("\n");
    expect(edit(intro, introEnd, introEnd, "x")).toBe("導入x\n1. 一つ\n9. 二つ");
  });

  it("IME変換中は振り直さず、確定後の編集で振り直す", () => {
    const doc = "1. 一つ\n9. 二つ";
    const lineEnd = doc.indexOf("\n");
    const composing = edit(doc, lineEnd, lineEnd, "x", "input.type.compose");
    expect(composing).toBe("1. 一つx\n9. 二つ");
    const committedEnd = composing.indexOf("\n");
    expect(edit(composing, committedEnd, committedEnd, "y")).toBe("1. 一つxy\n2. 二つ");
  });

  it("undoでは操作と振り直しをまとめて戻し、元の番号に戻る", () => {
    const doc = "1. 一つ\n9. 二つ";
    let state = EditorState.create({ doc, extensions: [history(), markdownLivePreview()] });
    const lineEnd = doc.indexOf("\n");
    state = state.update({ changes: { from: lineEnd, insert: "x" } }).state;
    expect(state.doc.toString()).toBe("1. 一つx\n2. 二つ");
    const view = {
      get state() {
        return state;
      },
      dispatch(spec: TransactionSpec) {
        state = state.update(spec).state;
      },
    } as unknown as EditorView;
    expect(undo(view)).toBe(true);
    expect(state.doc.toString()).toBe(doc);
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

  it("山括弧で囲んだURLとwwwで始まる裸URLを開ける", () => {
    expect(urlAt("[文字](<https://example.com>)", 2)).toBe("https://example.com");
    const doc = "見て www.example.com/path。";
    expect(urlAt(doc, doc.indexOf("www") + 2)).toBe("https://www.example.com/path");
  });

  it("表示されない記法の中のリンクは開けない", () => {
    const docs = [
      "> [文字](https://example.com)",
      "| a |\n|---|\n| [文字](https://example.com) |",
      "![画像](https://example.com/i.png)",
      "<https://example.com>",
      "[id]: https://example.com",
      "[文字][id]\n\n[id]: https://example.com",
    ];
    for (const doc of docs) {
      expect(urlAt(doc, doc.indexOf("https://") + 2)).toBeNull();
    }
    // 引用内リンクの表示テキスト部分も対象外です。
    const quoted = "> [文字](https://example.com)";
    expect(urlAt(quoted, quoted.indexOf("文字") + 1)).toBeNull();
  });

  it("画像や自動リンクの後ろにあるリンクも開ける", () => {
    const afterImage = "![画像](https://example.com/i.png) [文字](https://example.org)";
    expect(urlAt(afterImage, afterImage.indexOf("文字") + 1)).toBe("https://example.org");
    const afterAutolink = "<https://example.com> [文字](https://example.org)";
    expect(urlAt(afterAutolink, afterAutolink.indexOf("文字") + 1)).toBe("https://example.org");
  });

  it("リンクの表示テキスト内の裸URLは外側のリンクを開く", () => {
    const doc = "[**https://example.com**](https://example.org)";
    expect(urlAt(doc, doc.indexOf("example.com"))).toBe("https://example.org");
  });

  it("裸URLの終端ちょうどは開け、文末の句読点の先は開けない", () => {
    const doc = "https://example.com。";
    expect(urlAt(doc, "https://example.com".length)).toBe("https://example.com");
    expect(urlAt(doc, doc.length)).toBeNull();
    const link = "[文字](https://example.com)次";
    expect(urlAt(link, link.indexOf("次"))).toBeNull();
  });
});
