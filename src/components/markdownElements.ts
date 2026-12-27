import { Text } from "@codemirror/state";
import type { Tree } from "@lezer/common";
import { GFM, parser } from "@lezer/markdown";
import { analyzeListLines, parseListLine, type ListLine } from "./markdownInput";

/**
 * ライブ表示・メモ内検索で共有するMarkdown要素の抽出です。
 * 「どの記号が隠れるか」の判定をここに一本化し、表示側は装飾に、
 * 検索側は隠れ範囲に変換します。一覧検索（Rust側）とは共有できないため、
 * fixtures/markdown-visible-text.json の共通フィクスチャで
 * 表示テキストが一致することを契約テストで担保します。
 */

/** ライブ表示用のMarkdownパーサです。GFMはチェックボックスと裸URLのために有効にします。 */
export const markdownParser = parser.configure([GFM]);

/** 描画しない記法のサブツリーです。中身も生テキストのまま扱います。 */
const skippedNodes = new Set([
  "Blockquote",
  "FencedCode",
  "CodeBlock",
  "Table",
  "Image",
  "HTMLBlock",
  "Autolink",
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
  url: string | null;
}

export interface BareUrlElement extends ElementBase {
  kind: "bareUrl";
  url: string;
}

export interface ListItemElement extends ElementBase {
  kind: "listItem";
  lineFrom: number;
  lineTo: number;
  listMarkFrom: number;
  listMarkTo: number;
  markerText: string;
  /** 入力補助と同じ分解です。分解できない行はnullです。 */
  parsed: ListLine | null;
  /** 固定幅表示の対象かどうかです。 */
  fixedWidth: boolean;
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
  /** lezerがTaskとして解釈した場合のTaskMarkerの終わり位置です。 */
  taskMarkerTo: number | null;
}

export type MarkdownElement =
  HeadingElement | InlineElement | LinkElement | BareUrlElement | ListItemElement;

/**
 * lezerツリーから、ライブ表示の対象要素を出現順に抽出します。
 * 対象記法外（引用・コードブロック・表など）のサブツリーには降りません。
 */
export function collectMarkdownElements(tree: Tree, doc: Text): MarkdownElement[] {
  const elements: MarkdownElement[] = [];
  const cursor = tree.cursor();
  do {
    const node = cursor.node;
    if (skippedNodes.has(node.name)) {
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
        elements.push({
          kind: "link",
          from: node.from,
          to: node.to,
          textFrom,
          textTo,
          url: doc.sliceString(urlNode.from, urlNode.to),
          markerRanges: [
            { from: node.from, to: textFrom },
            { from: textTo, to: node.to },
          ],
        });
      }
    } else if (node.name === "URL" && node.parent?.name !== "Link") {
      // 裸URLです。文末の句読点などはリンクに含めません。
      let end = node.to;
      while (end > node.from && "。、！？）」』】,.!?;:".includes(doc.sliceString(end - 1, end))) {
        end -= 1;
      }
      elements.push({
        kind: "bareUrl",
        from: node.from,
        to: end,
        url: doc.sliceString(node.from, end),
        markerRanges: [],
      });
    } else if (node.name === "ListItem") {
      const element = listItemElement(node, doc);
      if (element) elements.push(element);
    }
  } while (cursor.next());
  return elements;
}

function listItemElement(
  node: ReturnType<Tree["cursor"]>["node"],
  doc: Text,
): ListItemElement | null {
  const listMark = node.getChild("ListMark");
  if (!listMark) return null;
  const task = node.getChild("Task");
  const taskMarker = task?.getChild("TaskMarker");
  const line = doc.lineAt(listMark.from);
  const parsed = parseListLine(line.text);
  // 入力補助と同じ分解ができた行だけ、固定幅表示の対象になります。
  const fixedWidth = parsed !== null && line.from + parsed.indent.length === listMark.from;
  const markerEnd = fixedWidth ? line.from + parsed.markerLength : listMark.to;
  // - [] はlezerがTaskとして解釈しないため、入力補助の分解でも判定します。
  const isTask = Boolean((task && taskMarker) || parsed?.kind === "task");
  const markerSlice = doc.sliceString(listMark.from, taskMarker?.to ?? markerEnd);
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
    fixedWidth,
    markerEnd,
    ordered: node.parent?.name === "OrderedList",
    isTask,
    checked: /\[x\]/i.test(markerSlice),
    emptyBracket,
    statePosition: emptyBracket
      ? listMark.from + markerSlice.indexOf("]")
      : (taskMarker?.from ?? listMark.from + 2) + 1,
    markerSlice,
    // リスト記号は種類によらず構造として扱い、検索対象から外します。
    // 固定幅表示の対象でない行は生テキストのままなので隠しません。
    taskMarkerTo: taskMarker?.to ?? null,
    markerRanges: fixedWidth ? [{ from: line.from, to: markerEnd }] : [],
  };
}

/**
 * Markdownライブ表示で隠れている範囲を返します。
 * 続き行の行頭スペースも表示上隠れています。
 */
export function hiddenMarkdownRanges(text: string): MarkdownRange[] {
  const doc = Text.of(text.split("\n"));
  const ranges: MarkdownRange[] = [];
  for (const element of collectMarkdownElements(markdownParser.parse(text), doc)) {
    ranges.push(...element.markerRanges);
  }
  for (const { lineNumber, continuation } of analyzeListLines(doc)) {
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
