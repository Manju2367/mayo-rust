import { EditorSelection, EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { describe, expect, it } from "vitest";
import { buildMarkdownDecorations, markdownLivePreview } from "./markdownLivePreview";

interface CollectedDecoration {
  from: number;
  to: number;
  className: string | undefined;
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

  it("箇条書きは•に、チェックボックスは部品に置き換わる", () => {
    const doc = "- 項目\n- [ ] 未完\n- [x] 完了\n本文";
    const { collected } = decorationsAt(doc, doc.length);
    const widgets = collected.filter((d) => d.hasWidget);
    expect(widgets.map((d) => doc.slice(d.from, d.to))).toEqual(["-", "- [ ]", "- [x]"]);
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
    expect(marker && doc.slice(marker.from, marker.to)).toBe("1.");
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

  it("カーソル時に見える記号には薄くするクラスが付く", () => {
    const doc = "# 見出し **太字**と[文字](https://example.com)\n- [ ] 未完";
    const markersAt = (cursor: number) =>
      decorationsAt(doc, cursor)
        .collected.filter((d) => d.className === "memo-md-marker")
        .map((d) => doc.slice(d.from, d.to));

    expect(markersAt(3)).toContain("#");
    expect(markersAt(doc.indexOf("太字") + 1)).toEqual(expect.arrayContaining(["**", "**"]));
    expect(markersAt(doc.indexOf("文字") + 1)).toEqual(
      expect.arrayContaining(["[", "](https://example.com)"]),
    );
    expect(markersAt(doc.length)).toContain("- [ ]");
  });

  it("隠れた記号はatomicRangesに入る", () => {
    const doc = "# 見出し\n本文";
    const { atomic } = decorationsAt(doc, doc.length);
    expect(atomic.map((r) => doc.slice(r.from, r.to))).toContain("# ");
  });
});
