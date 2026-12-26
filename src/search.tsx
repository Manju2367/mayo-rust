import { Text } from "@codemirror/state";
import { GFM, parser } from "@lezer/markdown";
import { analyzeListLines, parseListLine } from "./components/markdownInput";

/** メモ本文中の検索一致の範囲（UTF-16単位の開始・終了位置）です。 */
export interface SearchMatch {
  start: number;
  end: number;
}

/** ライブ表示で描画せず、生テキストのまま見える記法のサブツリーです。 */
const skippedNodes = new Set([
  "FencedCode",
  "CodeBlock",
  "Table",
  "Image",
  "HTMLBlock",
  "Autolink",
]);

/**
 * Markdownライブ表示で隠れている範囲を返します。
 * 表示側（markdownLivePreview）が記号を隠す範囲と揃え、
 * 検索では表示されている文字だけを対象にするために使います。
 * 箇条書き・チェックボックスの記号は丸・部品に置き換わるため隠れた扱いで、
 * 番号リストの番号は表示されるため対象に含めます。
 */
function hiddenMarkdownRanges(text: string): SearchMatch[] {
  const ranges: SearchMatch[] = [];
  const hide = (start: number, end: number) => {
    if (start < end) ranges.push({ start, end });
  };
  const lines = text.split("\n");
  const lineStarts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }
  const lineAt = (position: number) => {
    let index = lineStarts.findIndex((start, i) => {
      const end = start + lines[i].length;
      return position >= start && position <= end;
    });
    if (index === -1) index = lines.length - 1;
    return {
      from: lineStarts[index],
      to: lineStarts[index] + lines[index].length,
      text: lines[index],
    };
  };

  const cursor = parser.configure([GFM]).parse(text).cursor();
  do {
    const node = cursor.node;
    if (skippedNodes.has(node.name)) {
      if (!cursor.next(false)) break;
      continue;
    }
    if (/^ATXHeading[1-6]$/.test(node.name)) {
      const marks = node.getChildren("HeaderMark");
      const line = lineAt(node.from);
      const first = marks[0];
      if (first) {
        let end = first.to;
        while (end < line.to && text[end] === " ") end += 1;
        hide(first.from, end);
      }
      const last = marks[marks.length - 1];
      if (last && last !== first) {
        let start = last.from;
        while (start > line.from && text[start - 1] === " ") start -= 1;
        hide(start, last.to);
      }
    } else if (node.name === "StrongEmphasis") {
      const marks = node.getChildren("EmphasisMark");
      // 対象は ** 形式だけです（__ は生テキストのまま表示されます）。
      if (marks.length === 2 && text.startsWith("*", marks[0].from)) {
        hide(marks[0].from, marks[0].to);
        hide(marks[1].from, marks[1].to);
      }
    } else if (node.name === "InlineCode") {
      const marks = node.getChildren("CodeMark");
      if (marks.length === 2) {
        hide(marks[0].from, marks[0].to);
        hide(marks[1].from, marks[1].to);
      }
    } else if (node.name === "Link") {
      const marks = node.getChildren("LinkMark");
      if (marks.length >= 2) {
        hide(node.from, marks[0].to);
        hide(marks[1].from, node.to);
      }
    } else if (node.name === "ListItem") {
      const listMark = node.getChild("ListMark");
      if (!listMark) continue;
      const line = lineAt(listMark.from);
      const parsed = parseListLine(line.text);
      // 入力補助と同じ分解ができた行だけ、固定幅表示の対象になります。
      if (!parsed || line.from + parsed.indent.length !== listMark.from) continue;
      if (parsed.kind === "ordered") {
        // 番号は表示されるため、インデントと記号後ろの空白だけを隠します。
        hide(line.from, line.from + parsed.indent.length);
        const markerTextLength =
          parsed.indent.length + (parsed.numberLength ?? 0) + (parsed.delimiter?.length ?? 0);
        hide(line.from + markerTextLength, line.from + parsed.markerLength);
      } else {
        hide(line.from, line.from + parsed.markerLength);
      }
    }
  } while (cursor.next());

  // 続き行の行頭スペースは表示上隠れています。
  for (const { lineNumber, continuation } of analyzeListLines(Text.of(lines))) {
    if (!continuation) continue;
    const from = lineStarts[lineNumber - 1];
    hide(from, from + continuation.indentLength);
  }
  return ranges;
}

/**
 * Returns the UTF-16 ranges of case-insensitive matches in the memo text.
 * markdownがtrueのときは、ライブ表示で隠れている記号に触れる一致を除きます。
 */
export function findMatches(text: string, query: string, markdown = false): SearchMatch[] {
  if (query === "") return [];
  const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matcher = new RegExp(escapedQuery, "giu");
  const matches = Array.from(text.matchAll(matcher), (match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
  if (!markdown) return matches;
  const hidden = hiddenMarkdownRanges(text);
  return matches.filter(
    (match) => !hidden.some((range) => match.start < range.end && match.end > range.start),
  );
}
