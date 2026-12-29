import { Text } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import { analyzeListLines, markdownParser, parseListLine, type ListLine } from "./markdownShared";

export { markdownParser };

/**
 * ライブ表示・メモ内検索・リンクのクリック／ホバー判定で共有する
 * Markdown要素の抽出です。「どの記号が隠れるか」「どこがリンクか」の
 * 判定をここに一本化し、表示側は装飾に、検索側は隠れ範囲に、
 * クリック判定は要素の範囲とURLに変換します。一覧検索（Rust側）とは
 * 共有できないため、fixtures/markdown-visible-text.json の共通
 * フィクスチャで表示テキストが一致することを契約テストで担保します。
 */

/** 描画しない記法のサブツリーです。中身も生テキストのまま扱います。 */
const skippedNodes = new Set([
  "Blockquote",
  "FencedCode",
  "CodeBlock",
  "Table",
  "Image",
  "HTMLBlock",
  "Autolink",
  // 参照リンク定義 [id]: https://example.com のURL部分も生テキストです。
  "LinkReference",
]);

/** 本文中の範囲（UTF-16単位の開始・終了位置）です。 */
export interface MarkdownRange {
  from: number;
  to: number;
}

interface ElementBase {
  from: number;
  to: number;
  /** ライブ表示で隠れる記号の範囲です。 */
  markerRanges: MarkdownRange[];
}

export interface HeadingElement extends ElementBase {
  kind: "heading";
  /** 見出しの段（1〜6）です。表示側で3段までに丸めます。 */
  level: number;
  lineFrom: number;
  /** カーソル行で薄く表示する見出し記号そのものの範囲です。 */
  marks: MarkdownRange[];
}

export interface InlineElement extends ElementBase {
  kind: "strong" | "code";
  contentFrom: number;
  contentTo: number;
}

export interface LinkElement extends ElementBase {
  kind: "link";
  textFrom: number;
  textTo: number;
  /** 開くURLです。[文字](<https://…>) の山括弧は外してあります。 */
  url: string | null;
}

export interface BareUrlElement extends ElementBase {
  kind: "bareUrl";
  /**
   * 開くURLです。www.example.com のような裸URLは https:// を補います。
   * 表示テキストそのものは from〜to の範囲です。
   */
  url: string;
}

export interface ListItemElement extends ElementBase {
  kind: "listItem";
  lineFrom: number;
  lineTo: number;
  listMarkFrom: number;
  listMarkTo: number;
  markerText: string;
  /** 入力補助と同じ分解です。対象記法として成立した項目だけを返します。 */
  parsed: ListLine;
  /** 記号と後続空白までの終わり位置です。 */
  markerEnd: number;
  ordered: boolean;
  isTask: boolean;
  checked: boolean;
  /** - [] 形式（中に空白がない）かどうかです。 */
  emptyBracket: boolean;
  /** チェック状態を表す1文字の位置です。- [] の場合は ] の位置です。 */
  statePosition: number;
  /** 記号部分の生テキストです（チェックボックスの表示判定に使います）。 */
  markerSlice: string;
}

export type MarkdownElement =
  HeadingElement | InlineElement | LinkElement | BareUrlElement | ListItemElement;

/** 祖先ノードをたどり、条件に合うものがあるかどうかを返します。 */
function hasAncestor(node: SyntaxNode, predicate: (ancestor: SyntaxNode) => boolean): boolean {
  for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
    if (predicate(ancestor)) return true;
  }
  return false;
}

// 同じツリー・本文に対する抽出結果は使い回します。カーソル移動のたびに
// 装飾を作り直しても、ツリー走査は繰り返しません。パースが進むと
// ツリー自体が新しいものになるため、古い結果が残ることはありません。
// 返り値は共有されるので、呼び出し側で書き換えないでください。
const elementsCache = new WeakMap<Tree, WeakMap<Text, MarkdownElement[]>>();

/**
 * lezerツリーから、ライブ表示の対象要素を出現順に抽出します。
 * 対象記法外（引用・コードブロック・表など）のサブツリーには降りません。
 */
export function collectMarkdownElements(tree: Tree, doc: Text): MarkdownElement[] {
  const cached = elementsCache.get(tree)?.get(doc);
  if (cached) return cached;
  const elements = collectMarkdownElementsUncached(tree, doc);
  let byDoc = elementsCache.get(tree);
  if (!byDoc) {
    byDoc = new WeakMap();
    elementsCache.set(tree, byDoc);
  }
  byDoc.set(doc, elements);
  return elements;
}

function collectMarkdownElementsUncached(tree: Tree, doc: Text): MarkdownElement[] {
  const elements: MarkdownElement[] = [];
  const cursor = tree.cursor();
  for (;;) {
    const node = cursor.node;
    if (skippedNodes.has(node.name)) {
      // サブツリーには降りず、後続ノードへ進みます。着地したノード自体も
      // 次の繰り返しで処理します（continueで飛ばすと、画像の後ろの太字や
      // リンクのような後続要素を取りこぼします）。
      if (!cursor.next(false)) break;
      continue;
    }

    const heading = /^ATXHeading([1-6])$/.exec(node.name);
    if (heading) {
      const line = doc.lineAt(node.from);
      const marks = node
        .getChildren("HeaderMark")
        .map((mark) => ({ from: mark.from, to: mark.to }));
      const markerRanges: MarkdownRange[] = [];
      const first = marks[0];
      if (first) {
        let end = first.to;
        while (end < line.to && doc.sliceString(end, end + 1) === " ") end += 1;
        markerRanges.push({ from: first.from, to: end });
      }
      const last = marks[marks.length - 1];
      if (last && last !== first) {
        let start = last.from;
        while (start > line.from && doc.sliceString(start - 1, start) === " ") start -= 1;
        markerRanges.push({ from: start, to: last.to });
      }
      elements.push({
        kind: "heading",
        from: node.from,
        to: node.to,
        level: Number(heading[1]),
        lineFrom: line.from,
        marks,
        markerRanges,
      });
    } else if (node.name === "StrongEmphasis" || node.name === "InlineCode") {
      const marks = node.getChildren(node.name === "StrongEmphasis" ? "EmphasisMark" : "CodeMark");
      // 太字の対象は ** 形式だけです（__ は生テキストのままにします）。
      const supported =
        marks.length === 2 &&
        (node.name === "InlineCode" || doc.sliceString(marks[0].from, marks[0].to).startsWith("*"));
      if (supported) {
        elements.push({
          kind: node.name === "StrongEmphasis" ? "strong" : "code",
          from: node.from,
          to: node.to,
          contentFrom: marks[0].to,
          contentTo: marks[1].from,
          markerRanges: [
            { from: marks[0].from, to: marks[0].to },
            { from: marks[1].from, to: marks[1].to },
          ],
        });
      }
    } else if (node.name === "Link") {
      const marks = node.getChildren("LinkMark");
      const urlNode = node.getChild("URL");
      // 参照リンク [文字][id] は対象記法外のため生テキストのままにします。
      if (marks.length >= 2 && urlNode) {
        const textFrom = marks[0].to;
        const textTo = marks[1].from;
        const rawUrl = doc.sliceString(urlNode.from, urlNode.to);
        elements.push({
          kind: "link",
          from: node.from,
          to: node.to,
          textFrom,
          textTo,
          // [文字](<https://example.com>) の山括弧はURLの一部ではありません。
          url: rawUrl.startsWith("<") && rawUrl.endsWith(">") ? rawUrl.slice(1, -1) : rawUrl,
          markerRanges: [
            { from: node.from, to: textFrom },
            { from: textTo, to: node.to },
          ],
        });
      }
    } else if (node.name === "URL" && !hasAncestor(node, (ancestor) => ancestor.name === "Link")) {
      // 裸URLです。文末の句読点などはリンクに含めません。
      // リンクの表示テキスト内にあるURLは、そのリンクの一部として扱います。
      let end = node.to;
      while (end > node.from && "。、！？）」』】,.!?;:".includes(doc.sliceString(end - 1, end))) {
        end -= 1;
      }
      const text = doc.sliceString(node.from, end);
      elements.push({
        kind: "bareUrl",
        from: node.from,
        to: end,
        // www. で始まる裸URLはスキームがないため、開くときに https:// を補います。
        url: text.startsWith("www.") ? `https://${text}` : text,
        markerRanges: [],
      });
    } else if (node.name === "ListItem") {
      const element = listItemElement(node, doc);
      if (element) elements.push(element);
    }

    if (!cursor.next()) break;
  }
  return Object.freeze(elements) as MarkdownElement[];
}

/**
 * 対象記法として成立したリスト項目だけを要素にします。
 * 同行入れ子（- - 項目）の内側や、対象外の「*」「+」の配下の項目は
 * 生テキストのままにし、表示と検索の表示テキストを一致させます。
 * 外側の項目は従来通り固定幅表示の対象です。
 */
function listItemElement(node: SyntaxNode, doc: Text): ListItemElement | null {
  const listMark = node.getChild("ListMark");
  if (!listMark) return null;
  const line = doc.lineAt(listMark.from);
  const parsed = parseListLine(line.text);
  // 入力補助と同じ分解ができ、記号が行頭（インデントの直後）にある行だけが対象です。
  // 同行入れ子の内側は記号が行頭にないため、ここで外れます。
  if (!parsed || line.from + parsed.indent.length !== listMark.from) return null;
  // 「*」「+」の箇条書きは対象記法外のため、その配下の項目も対象にしません
  // （入力補助の判定とも揃えます）。
  const hasUnsupportedAncestor = hasAncestor(node, (ancestor) => {
    if (ancestor.name !== "ListItem") return false;
    const ancestorMark = ancestor.getChild("ListMark");
    if (!ancestorMark) return false;
    const markerText = doc.sliceString(ancestorMark.from, ancestorMark.to);
    return markerText === "*" || markerText === "+";
  });
  if (hasUnsupportedAncestor) return null;

  const taskMarker = node.getChild("Task")?.getChild("TaskMarker");
  const markerEnd = line.from + parsed.markerLength;
  // チェックボックスは - [ ] / - [] 形式だけです。1. [ ] のような
  // 番号リスト内の [ ] は本文として生テキストのままにします。
  const isTask = parsed.kind === "task";
  const markerSlice = doc.sliceString(listMark.from, markerEnd);
  const emptyBracket = markerSlice.includes("[]");
  return {
    kind: "listItem",
    from: node.from,
    to: node.to,
    lineFrom: line.from,
    lineTo: line.to,
    listMarkFrom: listMark.from,
    listMarkTo: listMark.to,
    markerText: doc.sliceString(listMark.from, listMark.to),
    parsed,
    markerEnd,
    ordered: parsed.kind === "ordered",
    isTask,
    checked: isTask && /\[x\]/i.test(markerSlice),
    emptyBracket,
    statePosition: emptyBracket
      ? listMark.from + markerSlice.indexOf("]")
      : (taskMarker?.from ?? listMark.from + 2) + 1,
    markerSlice,
    // リスト記号は種類によらず構造として扱い、検索対象から外します。
    markerRanges: [{ from: line.from, to: markerEnd }],
  };
}

/**
 * Markdownライブ表示で隠れている範囲を返します。
 * 続き行の行頭スペースも表示上隠れています。
 */
export function hiddenMarkdownRanges(text: string): MarkdownRange[] {
  const doc = Text.of(text.split("\n"));
  const tree = markdownParser.parse(text);
  const ranges: MarkdownRange[] = [];
  for (const element of collectMarkdownElements(tree, doc)) {
    ranges.push(...element.markerRanges);
  }
  for (const { lineNumber, continuation } of analyzeListLines(doc, tree)) {
    if (!continuation) continue;
    const from = doc.line(lineNumber).from;
    ranges.push({ from, to: from + continuation.indentLength });
  }
  return ranges.filter((range) => range.from < range.to);
}

/** ライブ表示で見えている文字だけを取り出します。 */
export function markdownVisibleText(text: string): string {
  const ranges = hiddenMarkdownRanges(text).sort((a, b) => a.from - b.from);
  let result = "";
  let position = 0;
  for (const range of ranges) {
    if (range.from > position) result += text.slice(position, range.from);
    position = Math.max(position, range.to);
  }
  return result + text.slice(position);
}
