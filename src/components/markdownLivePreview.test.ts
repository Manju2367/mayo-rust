// @vitest-environment jsdom

import { EditorSelection, EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { describe, expect, it } from "vitest";
import {
  CheckboxWidget,
  buildMarkdownDecorations,
  markdownLivePreview,
  markdownSelectionSignature,
} from "./markdownLivePreview";
import { collectMarkdownElements, markdownParser } from "./markdownElements";
import { analyzeListLines } from "./markdownShared";

interface CollectedDecoration {
  from: number;
  to: number;
  className: string | undefined;
  style: string | undefined;
  linkUrl: string | undefined;
  hasWidget: boolean;
}

/** カーソル位置を指定して装飾を作り、範囲とクラスの一覧にします。 */
function decorationsAt(doc: string, cursor: number) {
  const state = EditorState.create({
    doc,
    extensions: [markdownLivePreview()],
    selection: EditorSelection.cursor(cursor),
  });
  ensureSyntaxTree(state, doc.length, 5000);
  const { decorations, atomicRanges } = buildMarkdownDecorations(state);
  const collected: CollectedDecoration[] = [];
  const iterator = decorations.iter();
  while (iterator.value) {
    collected.push({
      from: iterator.from,
      to: iterator.to,
      className: iterator.value.spec.class as string | undefined,
      style: (iterator.value.spec.attributes as { style?: string } | undefined)?.style,
      linkUrl: (iterator.value.spec.attributes as Record<string, string> | undefined)?.[
        "data-link-url"
      ],
      hasWidget: iterator.value.spec.widget !== undefined,
    });
    iterator.next();
  }
  const atomic: { from: number; to: number }[] = [];
  const atomicIterator = atomicRanges.iter();
  while (atomicIterator.value) {
    atomic.push({ from: atomicIterator.from, to: atomicIterator.to });
    atomicIterator.next();
  }
  return { collected, atomic };
}

/** クラスなしの置換装飾（記号を隠す範囲）だけを取り出します。 */
function hiddenRanges(doc: string, cursor: number) {
  return decorationsAt(doc, cursor)
    .collected.filter((d) => d.className === undefined && !d.hasWidget)
    .map((d) => doc.slice(d.from, d.to));
}

describe("markdownLivePreviewの装飾", () => {
  it("見出しの記号はカーソル行以外で隠れ、見出しクラスが付く", () => {
    const doc = "# 見出し\n本文";
    const { collected } = decorationsAt(doc, doc.length);
    expect(hiddenRanges(doc, doc.length)).toContain("# ");
    expect(collected.some((d) => d.className?.includes("memo-md-h1"))).toBe(true);

    // カーソルが見出し行にある間は記号が見えます。
    expect(hiddenRanges(doc, 3)).not.toContain("# ");
  });

  it("####以降はh3相当になる", () => {
    const doc = "#### 深い見出し\n本文";
    const { collected } = decorationsAt(doc, doc.length);
    expect(collected.some((d) => d.className?.includes("memo-md-h3"))).toBe(true);
  });

  it("太字・コード・リンクの記号は要素の外で隠れ、中で見える", () => {
    const doc = "**太字**と`code`と[文字](https://example.com)\n次の行";
    const hidden = hiddenRanges(doc, doc.length);
    expect(hidden).toEqual(
      expect.arrayContaining(["**", "**", "`", "`", "[", "](https://example.com)"]),
    );

    // 太字の中にカーソルがあると、その記号だけ見えます。
    const hiddenInside = hiddenRanges(doc, 3);
    expect(hiddenInside).not.toContain("**");
    expect(hiddenInside).toContain("`");
  });

  it("箇条書きは丸の部品に、チェックボックスは部品に置き換わる", () => {
    const doc = "- 項目\n- [ ] 未完\n- [x] 完了\n本文";
    const { collected } = decorationsAt(doc, doc.length);
    const widgets = collected.filter((d) => d.hasWidget);
    // 後続の空白まで固定幅の記号領域に含めます。
    expect(widgets.map((d) => doc.slice(d.from, d.to))).toEqual(["- ", "- [ ] ", "- [x] "]);
    // チェック済みの本文には打ち消し用クラスが付きます。
    const done = collected.find((d) => d.className === "memo-md-task-done");
    expect(done && doc.slice(done.from, done.to)).toBe("完了");
  });

  it("チェックボックスの行にカーソルがあると生テキストに戻る", () => {
    const doc = "- [ ] 未完\n本文";
    const { collected } = decorationsAt(doc, 6);
    expect(collected.some((d) => d.hasWidget)).toBe(false);
  });

  it("番号リストの番号はそのまま残る", () => {
    const doc = "1. 番号\n本文";
    const { collected } = decorationsAt(doc, doc.length);
    expect(collected.some((d) => d.hasWidget)).toBe(false);
    const marker = collected.find((d) => d.className?.includes("memo-md-list-mark"));
    // 後続の空白まで固定幅の記号領域に含めます。
    expect(marker && doc.slice(marker.from, marker.to)).toBe("1. ");
    expect(marker?.className).toContain("memo-md-marker-slot");
  });

  it("裸URLはリンクになり、文末の句読点は含まない", () => {
    const doc = "見て https://example.org/path。\n本文";
    const { collected } = decorationsAt(doc, doc.length);
    const link = collected.find((d) => d.className === "memo-md-link");
    expect(link && doc.slice(link.from, link.to)).toBe("https://example.org/path");
  });

  it("対象外の記法は描画しない", () => {
    const doc = "> 引用\n~~消し~~と*斜体*\n```\n# コード内\n```\n本文";
    const { collected } = decorationsAt(doc, doc.length);
    // 記号を隠す装飾も、見出しクラスも付きません。
    expect(hiddenRanges(doc, doc.length)).toEqual([]);
    expect(collected.some((d) => d.className?.includes("memo-md-heading"))).toBe(false);
  });

  it("引用内・親のない深い字下げ・段落直後の番号は生テキストのままにする", () => {
    const docs = [
      "> - [] 項目",
      "> - 項目",
      "> 1. 項目",
      "    - 項目",
      "\t- 項目",
      "文章\n2. 項目",
    ];
    for (const doc of docs) {
      const { collected } = decorationsAt(doc, doc.length);
      expect(hiddenRanges(doc, doc.length)).toEqual([]);
      expect(collected.some((d) => d.hasWidget)).toBe(false);
      expect(collected.some((d) => d.className?.includes("memo-md-list-line"))).toBe(false);
      expect(
        analyzeListLines(EditorState.create({ doc }).doc).every((line) => line.list === null),
      ).toBe(true);
    }
  });

  it("カーソル時に見える記号には薄くするクラスが付く", () => {
    const doc = "# 見出し **太字**と[文字](https://example.com)\n- [ ] 未完";
    const markersAt = (cursor: number) =>
      decorationsAt(doc, cursor)
        .collected.filter((d) => d.className?.split(" ").includes("memo-md-marker"))
        .map((d) => doc.slice(d.from, d.to));

    expect(markersAt(3)).toContain("#");
    expect(markersAt(doc.indexOf("太字") + 1)).toEqual(expect.arrayContaining(["**", "**"]));
    expect(markersAt(doc.indexOf("文字") + 1)).toEqual(
      expect.arrayContaining(["[", "](https://example.com)"]),
    );
    expect(markersAt(doc.length)).toContain("- [ ] ");
  });

  it("リスト行には入れ子段数に応じた行装飾が付き、行頭スペースは隠れる", () => {
    const doc = "- 親\n  - 子\n    - 孫\n本文";
    const { collected } = decorationsAt(doc, doc.length);
    const listLines = collected.filter((d) => d.className === "memo-md-list-line");
    expect(listLines.map((d) => d.style)).toEqual([
      "--memo-md-indent: 0",
      "--memo-md-indent: 1",
      "--memo-md-indent: 2",
    ]);
    expect(hiddenRanges(doc, doc.length)).toEqual(expect.arrayContaining(["  ", "    "]));
  });

  it("従来の4スペース字下げでも段数は構造通りに表示される", () => {
    const doc = "- 親\n    - 子\n        - 孫\n本文";
    const listLines = decorationsAt(doc, doc.length).collected.filter(
      (d) => d.className === "memo-md-list-line",
    );
    expect(listLines.map((d) => d.style)).toEqual([
      "--memo-md-indent: 0",
      "--memo-md-indent: 1",
      "--memo-md-indent: 2",
    ]);
  });

  it("カーソル行の生記号も固定幅の記号領域に入る", () => {
    const doc = "- 項目\n本文";
    const { collected } = decorationsAt(doc, 2);
    const slot = collected.find((d) => d.className?.includes("memo-md-marker-slot"));
    expect(slot && doc.slice(slot.from, slot.to)).toBe("- ");
  });

  it("続き行は行頭スペースが隠れ、親項目の段数で装飾される", () => {
    const doc = "1. 項目\n   続きの行\n   もう一行\n本文";
    const { collected } = decorationsAt(doc, doc.length);
    const continuations = collected.filter((d) => d.className === "memo-md-continuation-line");
    expect(continuations).toHaveLength(2);
    expect(continuations.map((d) => d.style)).toEqual([
      "--memo-md-indent: 0",
      "--memo-md-indent: 0",
    ]);
    expect(hiddenRanges(doc, doc.length)).toContain("   ");
  });

  it("入れ子を挟んだ親項目の続き行も判定できる", () => {
    const doc = "- 親\n    - 子\n  親の続き\n本文";
    const { collected } = decorationsAt(doc, doc.length);
    const continuations = collected.filter((d) => d.className === "memo-md-continuation-line");
    expect(continuations).toHaveLength(1);
    expect(doc.slice(continuations[0].from, continuations[0].from + 2)).toBe("  ");
  });

  it("Shift+Enter直後の空の続き行も装飾され、行頭スペースが隠れる", () => {
    // 改行直後はスペースだけの行で、カーソルはその行末にあります。
    const doc = "- 項目\n  \n本文";
    const cursor = doc.indexOf("\n本文");
    const { collected } = decorationsAt(doc, cursor);
    const continuations = collected.filter((d) => d.className === "memo-md-continuation-line");
    expect(continuations).toHaveLength(1);
    expect(continuations[0].style).toBe("--memo-md-indent: 0");
    expect(hiddenRanges(doc, cursor)).toContain("  ");

    // 入力を始めた後も同じ装飾のままです（位置が跳ねません）。
    const typed = "- 項目\n  続き\n本文";
    const typedDecorations = decorationsAt(typed, typed.indexOf("続き") + 2).collected;
    expect(
      typedDecorations.filter((d) => d.className === "memo-md-continuation-line"),
    ).toHaveLength(1);
  });

  it("チェックボックスの入力途中は固定幅領域に入らず生テキストで打てる", () => {
    const slotText = (doc: string) => {
      const { collected } = decorationsAt(doc, doc.length);
      const slot = collected.find((d) => d.className?.includes("memo-md-marker-slot"));
      return slot && doc.slice(slot.from, slot.to);
    };
    const widgetText = (doc: string, cursor: number = doc.length) => {
      const { collected } = decorationsAt(doc, cursor);
      return collected.filter((d) => d.hasWidget).map((d) => doc.slice(d.from, d.to));
    };
    // 入力途中の全状態では記号スロットを使いません。
    for (const typing of ["-", "- [", "- []", "- [ ", "- [ ]", "- [x]"]) {
      expect(slotText(typing)).toBeUndefined();
      expect(widgetText(typing)).toEqual([]);
    }
    const typing = decorationsAt("- [", 3).collected.find((d) =>
      d.className?.includes("memo-md-marker-typing"),
    );
    expect(typing && "- [".slice(typing.from, typing.to)).toBe("-");
    // 完成した空のチェックボックスは、生記号の部品になります
    // （カーソルを本文開始位置に置くためです）。
    expect(widgetText("- [ ] ")).toEqual(["- [ ] "]);
    expect(widgetText("- [] ")).toEqual(["- [] "]);
    // 番号リストの入力途中も同様に確認します。
    expect(slotText("1.")).toBeUndefined();
    expect(widgetText("1. ")).toEqual(["1. "]);
  });

  it("- [] 形式もチェックボックスとして表示される", () => {
    const doc = "- [] 未完\n本文";
    const { collected } = decorationsAt(doc, doc.length);
    const widgets = collected.filter((d) => d.hasWidget);
    expect(widgets.map((d) => doc.slice(d.from, d.to))).toEqual(["- [] "]);
    // カーソル行では生記号が固定幅領域に入ります。
    const active = decorationsAt(doc, 5).collected;
    const slot = active.find((d) => d.className?.includes("memo-md-marker-slot"));
    expect(slot && doc.slice(slot.from, slot.to)).toBe("- [] ");
  });

  it("Enterで継続した直後の空項目は生記号の部品になり、カーソルが本文位置に来る", () => {
    const widgetText = (doc: string) => {
      const { collected, atomic } = decorationsAt(doc, doc.length);
      return {
        widgets: collected.filter((d) => d.hasWidget).map((d) => doc.slice(d.from, d.to)),
        atomic: atomic.map((r) => doc.slice(r.from, r.to)),
      };
    };
    // 箇条書き・番号・チェックボックス・入れ子のすべてで、
    // 空項目の記号範囲が部品として置き換わり、矢印キーで飛ばせます。
    expect(widgetText("- 項目\n- ").widgets).toContain("- ");
    expect(widgetText("1. 項目\n2. ").widgets).toEqual(["2. "]);
    expect(widgetText("- [ ] 項目\n- [ ] ").widgets).toContain("- [ ] ");
    expect(widgetText("- 親\n    - ").widgets).toContain("- ");
    expect(widgetText("- 項目\n- ").atomic).toContain("- ");
    // 入力を始めると通常の生記号表示に戻ります。
    const typed = decorationsAt("- 項目\n- あ", 8).collected;
    expect(typed.filter((d) => d.hasWidget)).toHaveLength(1);
    const slot = typed.find((d) => d.className?.includes("memo-md-marker-slot"));
    expect(slot && "- 項目\n- あ".slice(slot.from, slot.to)).toBe("- ");
  });

  it("タブで字下げした行は続き行にせず、タブを隠さない", () => {
    // 箇条書きの下のタブ2個・番号リストの下のタブ3個・
    // チェックボックスの下のタブ6個は、文字数が本文開始位置と
    // 一致しても続き行ではありません。
    for (const doc of [
      "- 項目\n\t\t",
      "- 項目\n\t\t字下げ",
      "1. 項目\n\t\t\t",
      "- [ ] 項目\n\t\t\t\t\t\t",
    ]) {
      const { collected } = decorationsAt(doc, doc.length);
      expect(collected.some((d) => d.className === "memo-md-continuation-line")).toBe(false);
      expect(hiddenRanges(doc, doc.length).some((range) => range.includes("\t"))).toBe(false);
    }
    // 入れ子項目の下でも同様です。
    const nested = "- 親\n    - 子\n\t\t\t\t\t\t";
    const { collected } = decorationsAt(nested, nested.length);
    expect(collected.some((d) => d.className === "memo-md-continuation-line")).toBe(false);
  });

  it("空の続き行にTabを打っても続き行の装飾が残り、タブは隠れない", () => {
    // Shift+Enter直後の空の続き行でTabを打つと、続き行スペースの
    // 後ろにタブが付きます。装飾が外れると左余白が消えた分と
    // タブ幅が相殺し、入力できていないように見えます。
    for (const [doc, indent] of [
      ["- 項目\n  \t", "  "],
      ["- 項目\n  \t\t", "  "],
      ["1. 項目\n   \t", "   "],
      ["- [ ] 項目\n      \t", "      "],
      ["- 親\n    - 子\n      \t", "      "],
      // 文字のある続き行の行頭・行末のタブも隠れません。
      ["- 項目\n  \t続き", "  "],
      ["- 項目\n  続き\t", "  "],
    ] as const) {
      const { collected } = decorationsAt(doc, doc.length);
      expect(collected.some((d) => d.className === "memo-md-continuation-line")).toBe(true);
      expect(hiddenRanges(doc, doc.length)).toContain(indent);
      expect(hiddenRanges(doc, doc.length).some((range) => range.includes("\t"))).toBe(false);
    }
  });

  it("空行を挟んだ字下げ行や、リストでない字下げは続き行にしない", () => {
    const doc = "- 項目\n\n  空行の後\n    ただの字下げ\n本文";
    const { collected } = decorationsAt(doc, doc.length);
    expect(collected.some((d) => d.className === "memo-md-continuation-line")).toBe(false);
  });

  it("続き行の表示判定は入力側の判定と一致する", () => {
    // 入力側と表示側で判定を共有しているため、装飾される続き行と
    // analyzeListLinesが続き行とする行は常に同じです。
    const continuationLines = (doc: string) => {
      const state = EditorState.create({ doc });
      const judged = analyzeListLines(state.doc)
        .filter((line) => line.continuation !== null)
        .map((line) => line.lineNumber);
      const decorated = decorationsAt(doc, doc.length)
        .collected.filter((d) => d.className === "memo-md-continuation-line")
        .map((d) => doc.slice(0, d.from).split("\n").length);
      return { judged, decorated };
    };
    const cases: [string, number[]][] = [
      // 空の続き行と、その後ろの続き行。
      ["- 項目\n  \n  続き\n本文", [2, 3]],
      // 続き行でない字下げ行を挟むと文脈が閉じます。
      ["- 項目\n   字下げ\n  続きのつもり\n本文", []],
      // 親の続き行で入れ子の文脈が閉じ、深い字下げは親の追加段の続き行です。
      ["- 親\n    - 子\n  親の続き\n      子の続きのつもり\n本文", [3, 4]],
      // 続き行だけを1段深くした行も続き行として装飾されます。
      ["- 項目\n      深い続き\n本文", [2]],
      // 別種類の項目で前の番号リストの文脈が閉じます。
      ["1. 項目\n- 箇条\n   続きのつもり\n本文", []],
      // 入れ子を挟んだ親の続き行と、子の続き行。
      ["- 親\n    - 子\n      子の続き\n  親の続き\n本文", [3, 4]],
      // 続き行スペースの後ろのタブは続き行のままです。
      ["- 項目\n  \t\n本文", [2]],
    ];
    for (const [doc, expected] of cases) {
      const { judged, decorated } = continuationLines(doc);
      expect(judged).toEqual(expected);
      expect(decorated).toEqual(expected);
    }
  });

  it("同行入れ子リストは外側だけ装飾し、内側は生テキストのままにする", () => {
    const widgetText = (doc: string, cursor: number = doc.length) =>
      decorationsAt(doc, cursor)
        .collected.filter((d) => d.hasWidget)
        .map((d) => doc.slice(d.from, d.to));
    // 外側の丸だけが部品になり、内側の記号はそのまま見えます。
    expect(widgetText("- - 項目\n本文")).toEqual(["- "]);
    expect(widgetText("- - [ ] 項目\n本文")).toEqual(["- "]);
    expect(widgetText("- - - あ\n本文")).toEqual(["- "]);
    // 内側のチェック済みでも、本文に打ち消しは付きません。
    const done = decorationsAt("- - [x] 済み\n本文", "- - [x] 済み\n本文".length).collected;
    expect(done.some((d) => d.className === "memo-md-task-done")).toBe(false);
    // カーソル行でも固定幅の記号領域は外側だけです。
    const active = decorationsAt("- - 項目", 5).collected;
    const slots = active.filter((d) => d.className?.includes("memo-md-marker-slot"));
    expect(slots.map((d) => "- - 項目".slice(d.from, d.to))).toEqual(["- "]);
    // 入力途中の同行入れ子でも、内側に部品は付きません。
    expect(widgetText("- - [", 5)).toEqual([]);
    expect(widgetText("- - [ ]", 7)).toEqual([]);
  });

  it("対象外の箇条書きの配下と番号リスト内の[ ]は装飾しない", () => {
    for (const doc of ["* [ ] 項目\n本文", "* 親\n    - 子\n本文", "1. [ ] 項目\n本文"]) {
      const { collected } = decorationsAt(doc, doc.length);
      expect(collected.some((d) => d.hasWidget)).toBe(false);
    }
    // 番号リストは番号だけが固定幅領域に入り、[ ] は本文として見えます。
    const doc = "1. [ ] 項目\n本文";
    const marker = decorationsAt(doc, doc.length).collected.find((d) =>
      d.className?.includes("memo-md-list-mark"),
    );
    expect(marker && doc.slice(marker.from, marker.to)).toBe("1. ");
  });

  it("山括弧URLとwww裸URLは開けるURLをdata属性に持つ", () => {
    const doc = "[文字](<https://example.com>) と www.example.org/path。\n本文";
    const links = decorationsAt(doc, doc.length).collected.filter(
      (d) => d.className === "memo-md-link",
    );
    expect(links.map((d) => doc.slice(d.from, d.to))).toEqual(["文字", "www.example.org/path"]);
    expect(links.map((d) => d.linkUrl)).toEqual([
      "https://example.com",
      "https://www.example.org/path",
    ]);
  });

  it("引用内・表内・画像・自動リンク・参照リンク定義にはリンク装飾が付かない", () => {
    const docs = [
      "> [文字](https://example.com)\n本文",
      "| a |\n|---|\n| [文字](https://example.com) |\n\n本文",
      "![画像](https://example.com/i.png)\n本文",
      "<https://example.com>\n本文",
      "[id]: https://example.com\n\n本文",
    ];
    for (const doc of docs) {
      const { collected } = decorationsAt(doc, doc.length);
      expect(collected.some((d) => d.className === "memo-md-link")).toBe(false);
    }
  });

  it("画像の後ろの太字や、引用・フェンスの後ろの見出しも装飾される", () => {
    const bold = "![画像](https://example.com/i.png) **太字**\n本文";
    expect(hiddenRanges(bold, bold.length)).toEqual(["**", "**"]);
    for (const doc of ["> 引用\n# 見出し\n本文", "```\ncode\n```\n# 見出し\n本文"]) {
      const { collected } = decorationsAt(doc, doc.length);
      expect(collected.some((d) => d.className?.includes("memo-md-h1"))).toBe(true);
      expect(hiddenRanges(doc, doc.length)).toContain("# ");
    }
  });

  it("隠れた記号はatomicRangesに入る", () => {
    const doc = "# 見出し\n本文";
    const { atomic } = decorationsAt(doc, doc.length);
    expect(atomic.map((r) => doc.slice(r.from, r.to))).toContain("# ");
  });
});

describe("装飾の再構築削減（M2）", () => {
  it("同じツリー・本文の要素抽出とリスト判定は使い回す", () => {
    const doc = EditorState.create({ doc: "- 項目\n  続き" }).doc;
    const tree = markdownParser.parse(doc.toString());
    expect(collectMarkdownElements(tree, doc)).toBe(collectMarkdownElements(tree, doc));
    expect(analyzeListLines(doc)).toBe(analyzeListLines(doc));
  });

  it("記号の出し入れが変わらないカーソル移動では署名が変わらない", () => {
    const doc = "# 見出し\n**太字**と通常文\n- 項目";
    const signatureAt = (cursor: number) => {
      const state = EditorState.create({
        doc,
        extensions: [markdownLivePreview()],
        selection: EditorSelection.cursor(cursor),
      });
      ensureSyntaxTree(state, doc.length, 5000);
      return markdownSelectionSignature(state);
    };
    // 同じ行の中で、太字の外を動く分には変わりません。
    expect(signatureAt(doc.indexOf("と") + 1)).toBe(signatureAt(doc.indexOf("通常")));
    // 太字の中へ入る、別の行へ移ると変わります。
    expect(signatureAt(doc.indexOf("太字"))).not.toBe(signatureAt(doc.indexOf("と") + 1));
    expect(signatureAt(3)).not.toBe(signatureAt(doc.indexOf("と") + 1));
  });
});

describe("CheckboxWidget（M3）", () => {
  it("絶対位置が違っても同じ状態ならeqで、クリックはDOMの現在位置で切り替える", () => {
    const dispatched: unknown[] = [];
    let domPosition = 10;
    const view = {
      posAtDOM: () => domPosition,
      dispatch: (spec: unknown) => dispatched.push(spec),
    };
    const widget = new CheckboxWidget(false, 3);
    const dom = widget.toDOM(view as never);
    // 上の行に文字が増えて位置がずれても、eqのままDOMが使い回されます。
    expect(widget.eq(new CheckboxWidget(false, 3))).toBe(true);
    expect(widget.eq(new CheckboxWidget(true, 3))).toBe(false);
    domPosition = 25;
    dom.querySelector("input")?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(dispatched).toEqual([{ changes: { from: 28, to: 29, insert: "x" } }]);
  });

  it("updateDOMで状態を更新してもクリックが古い状態を読まない", () => {
    const dispatched: unknown[] = [];
    const view = {
      posAtDOM: () => 0,
      dispatch: (spec: unknown) => dispatched.push(spec),
    };
    const dom = new CheckboxWidget(false, 3).toDOM(view as never);
    expect(new CheckboxWidget(true, 3).updateDOM(dom)).toBe(true);
    const checkbox = dom.querySelector<HTMLInputElement>("input");
    expect(checkbox?.checked).toBe(true);
    checkbox?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(dispatched).toEqual([{ changes: { from: 3, to: 4, insert: " " } }]);
  });

  it("- [] 形式はxを挿入する", () => {
    const dispatched: unknown[] = [];
    const view = {
      posAtDOM: () => 5,
      dispatch: (spec: unknown) => dispatched.push(spec),
    };
    const dom = new CheckboxWidget(false, 3, true).toDOM(view as never);
    dom.querySelector("input")?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(dispatched).toEqual([{ changes: { from: 8, insert: "x" } }]);
  });
});
