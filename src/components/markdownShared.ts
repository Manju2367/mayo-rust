import type { Text } from "@codemirror/state";
import type { Tree } from "@lezer/common";
import { GFM, parser } from "@lezer/markdown";

/**
 * 入力補助・ライブ表示・メモ内検索・リンク判定で共有するMarkdownの判定です。
 * 要素抽出（markdownElements）と入力補助（markdownInput）の両方から使うため、
 * 循環importにならないよう共通部分をここに置きます。
 */

/** ライブ表示用のMarkdownパーサです。GFMはチェックボックスと裸URLのために有効にします。 */
export const markdownParser = parser.configure([GFM]);

/** インデント1段分のスペース数です。 */
export const LIST_INDENT_SPACES = 2;

/** リスト行の行頭記号を分解したものです。 */
export interface ListLine {
  /** 行頭のインデント（空白またはタブ）。 */
  indent: string;
  /** 記号の種類です。 */
  kind: "bullet" | "ordered" | "task";
  /** 番号リストの現在の番号です。 */
  number?: number;
  /** 番号リストの番号部分の文字数です（先行ゼロも含みます）。 */
  numberLength?: number;
  /** 番号の後ろの区切り文字（. か )）です。 */
  delimiter?: string;
  /** 行頭記号と後続の空白までの長さです。 */
  markerLength: number;
  /** 記号の後ろの本文です。 */
  content: string;
}

// チェックボックスは - [ ] / - [x] のほか、中に空白のない - [] も受け付けます。
// 番号はMarkdownの仕様通り1〜9桁までです（10桁以上はただの文字列です）。
const listLinePattern =
  /^([ \t]*)(?:(-)([ \t]+)(\[(?: |x|X)?\][ \t]+)?|(\d{1,9})([.)])([ \t]+))(.*)$/;

/** 行テキストがリスト項目なら分解し、そうでなければnullを返します。 */
export function parseListLine(text: string): ListLine | null {
  const match = listLinePattern.exec(text);
  if (!match) return null;
  const [, indent, bullet, bulletSpace, task, number, delimiter, orderedSpace, content] = match;
  if (bullet) {
    return {
      indent,
      kind: task ? "task" : "bullet",
      markerLength: indent.length + bullet.length + bulletSpace.length + (task?.length ?? 0),
      content,
    };
  }
  return {
    indent,
    kind: "ordered",
    number: Number(number),
    numberLength: number.length,
    delimiter,
    markerLength: indent.length + number.length + delimiter.length + orderedSpace.length,
    content,
  };
}

/** 続き行の判定結果です。 */
export interface ContinuationLineInfo {
  /** 親リスト項目の行番号です。 */
  parentLineNumber: number;
  /** 行頭の半角スペースの数です（親項目の本文開始位置＋追加段数×2）。 */
  indentLength: number;
  /** 親項目の本文位置から追加で深くした段数です。 */
  extraLevels: number;
  /** 表示上の入れ子段数です（親項目の段数＋追加段数）。 */
  level: number;
  /** 追加段がないときにShift+Tabで戻る行頭スペース数です。 */
  outdentIndentLength: number;
}

/** 1行分のリスト判定です。入力補助とライブ表示で共有します。 */
export interface AnalyzedListLine {
  /** 行番号です（1始まり）。 */
  lineNumber: number;
  /** リスト項目ならその分解、そうでなければnullです。 */
  list: ListLine | null;
  /** 続き行ならその判定、そうでなければnullです。 */
  continuation: ContinuationLineInfo | null;
  /** 表示上の入れ子段数です（リスト項目は祖先項目の数、続き行はその段数）。 */
  level: number;
  /** リスト項目の親項目のインデント文字数です。親がなければnullです。 */
  parentIndentLength: number | null;
}

/**
 * 描画しないブロック記法です。中身の行は生テキストのまま扱い、
 * リスト項目・続き行のどちらにもしません。
 */
const skippedBlockNodes = new Set(["Blockquote", "FencedCode", "CodeBlock", "Table", "HTMLBlock"]);

/** リスト項目の文脈です。続き行の判定に使います。 */
interface ListContext {
  lineNumber: number;
  /** 行頭インデントの文字数です。 */
  indentLength: number;
  /** 本文開始位置（インデント＋記号幅）です。 */
  contentIndent: number;
  level: number;
  /** この項目の続き行を1段浅くしたときの行頭スペース数です。 */
  shallowerIndent: number;
}

/** lezerツリー上のリスト項目1件分の情報です。 */
interface TreeListItem {
  lineNumber: number;
  markerText: string;
  /** 行頭で分解できた場合の分解です。同行入れ子や対象外の記号ではnullです。 */
  parsed: ListLine | null;
}

/**
 * lezerツリーから、対象記法のリスト項目の行と、生テキストのブロック行を集めます。
 *
 * リスト項目かどうかは表示・メモ内検索と同じlezerの判定を正とします。
 * フェンス／HTMLブロック内、深すぎる字下げ、段落を割り込めない番号、
 * 区切り線、10桁以上の番号などはlezerがリスト項目にしないため、
 * 入力側でもリストとして扱いません。逆に通常行を挟んだ入れ子のように
 * lezerがリスト項目にする行は、入力側でもリストとして扱います。
 * 「*」「+」の箇条書きは対象記法外のため、その中に入れ子になった
 * 項目も対象にしません（表示側の固定幅表示とも揃えます）。
 */
function classifyListLines(
  doc: Text,
  tree: Tree,
): {
  supported: Map<number, { list: ListLine; ancestors: TreeListItem[] }>;
  rawLines: Map<number, boolean>;
} {
  const supported = new Map<number, { list: ListLine; ancestors: TreeListItem[] }>();
  // 生テキスト行の行番号から、そのブロックがリスト項目の中にあるかどうかへの対応です。
  const rawLines = new Map<number, boolean>();

  function visit(node: ReturnType<Tree["cursor"]>["node"], ancestors: TreeListItem[]) {
    if (skippedBlockNodes.has(node.name)) {
      const firstLine = doc.lineAt(node.from).number;
      const lastLine = doc.lineAt(Math.max(node.from, node.to - 1)).number;
      for (let lineNumber = firstLine; lineNumber <= lastLine; lineNumber += 1) {
        if (!rawLines.has(lineNumber)) rawLines.set(lineNumber, ancestors.length > 0);
      }
      return;
    }

    let childAncestors = ancestors;
    if (node.name === "ListItem") {
      const listMark = node.getChild("ListMark");
      const line = listMark ? doc.lineAt(listMark.from) : doc.lineAt(node.from);
      const parsed = parseListLine(line.text);
      const lineStartParsed =
        listMark && parsed && line.from + parsed.indent.length === listMark.from ? parsed : null;
      const item: TreeListItem = {
        lineNumber: line.number,
        markerText: listMark ? doc.sliceString(listMark.from, listMark.to) : "",
        parsed: lineStartParsed,
      };
      const hasUnsupportedAncestor = ancestors.some(
        (ancestor) => ancestor.markerText === "*" || ancestor.markerText === "+",
      );
      if (lineStartParsed && !hasUnsupportedAncestor && !supported.has(line.number)) {
        supported.set(line.number, { list: lineStartParsed, ancestors });
      }
      childAncestors = [...ancestors, item];
    }

    for (let child = node.firstChild; child; child = child.nextSibling) {
      visit(child, childAncestors);
    }
  }

  visit(tree.topNode, []);
  return { supported, rawLines };
}

/** 分解済みの項目から、続き行判定用の文脈を作ります。 */
function listContext(
  lineNumber: number,
  list: ListLine,
  shallowerIndent: number,
  level: number,
): ListContext {
  return {
    lineNumber,
    indentLength: list.indent.length,
    contentIndent: list.markerLength,
    level,
    shallowerIndent,
  };
}

/**
 * 続き行の位置に合う、最も深い（最後に開いた）文脈を探します。
 * 本文開始位置ちょうどか、そこから1段単位で深い位置が対象です。
 * 入れ子項目の本文位置と親項目の追加段が重なる場合は、
 * より深い入れ子項目を優先します。
 */
function findContinuationContext(stack: ListContext[], indentLength: number): number {
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const extra = indentLength - stack[index].contentIndent;
    if (extra >= 0 && extra % LIST_INDENT_SPACES === 0) return index;
  }
  return -1;
}

/** 文脈と行頭スペース数から、続き行判定を作ります。 */
function continuationInfo(context: ListContext, indentLength: number): ContinuationLineInfo {
  const extraLevels = (indentLength - context.contentIndent) / LIST_INDENT_SPACES;
  return {
    parentLineNumber: context.lineNumber,
    indentLength,
    extraLevels,
    level: context.level + extraLevels,
    outdentIndentLength: context.shallowerIndent,
  };
}

// 同じ本文に対する判定は使い回します。本文（Text）は不変で、
// 打鍵のたびに新しい本文になるため、古い判定が残ることはありません。
// 返り値は共有されるので、呼び出し側で書き換えないでください。
const analyzedCache = new WeakMap<Text, AnalyzedListLine[]>();

/**
 * 全行について、リスト項目か続き行かを判定します。
 * 入力側と表示側で判定がずれないよう、この1か所だけが判定を持ちます。
 *
 * リスト項目かどうかはlezerの判定を正とします（classifyListLines参照）。
 * 対象記法外の形（フェンス／HTMLブロック内、引用内、深すぎる字下げ、
 * 段落直後の1以外から始まる番号、区切り線など）は、表示・検索と
 * 同じく生テキストとして扱い、Enter継続・Tab・Backspace解除・
 * 矢印スキップ・再ナンバリングの対象にしません。
 *
 * 続き行は、まだ閉じていないリスト項目のうち、行頭の半角スペース数が
 * 本文開始位置（インデント＋記号幅）か、そこから1段（2スペース）単位で
 * 深くした位置に一致する項目の続き行として判定します。続き行だけを
 * Tabで深くした場合も、スペースが見える通常の字下げではなく、
 * 続き行として表示・入力の両方で扱うためです。入れ子の項目を挟んで親項目の続き行に
 * なる場合は、親項目の文脈が残っているため判定できます。
 * 一方、浅い項目・別種類の項目・親項目の続き行などで閉じた
 * 深い項目の文脈は捨てるため、その項目の本文開始位置に合わせた
 * 行は続き行になりません。空行（続き行スペースだけの行を除く）や
 * 続き行でない字下げ行・通常行を挟んだ場合も文脈は閉じます。
 * 空の続き行の後ろの続き行は、文脈が残っているため続き行です。
 * リスト項目の中にあるフェンス等のブロック行は続き行にはしませんが、
 * 項目の文脈は閉じないため、ブロックの後ろの続き行は判定できます。
 *
 * 続き行のインデントはShift+Enterが入れる半角スペースだけを対象にします。
 * タブも数えると、例えば箇条書きの下でタブを2回打った行が
 * 本文開始位置（2文字）と一致して続き行と誤判定され、
 * 表示装飾でタブが隠れてカーソルが進まないように見えます。
 * 空の続き行スペースの後ろにタブがある行は続き行のままで、
 * 隠れるのは続き行スペースだけです。
 */
export function analyzeListLines(doc: Text, tree?: Tree): AnalyzedListLine[] {
  const cached = analyzedCache.get(doc);
  if (cached) return cached;

  const { supported, rawLines } = classifyListLines(
    doc,
    tree ?? markdownParser.parse(doc.toString()),
  );
  const analyzed: AnalyzedListLine[] = [];
  let stack: ListContext[] = [];

  for (let lineNumber = 1; lineNumber <= doc.lines; lineNumber += 1) {
    const line = doc.line(lineNumber);

    // フェンス・HTML・引用・表・コードブロックの中身は生テキストです。
    // リスト項目の外にあるブロックは項目の文脈を閉じますが、
    // 項目の中にあるブロックは文脈を閉じません。
    const rawInsideItem = rawLines.get(lineNumber);
    if (rawInsideItem !== undefined) {
      if (!rawInsideItem) stack = [];
      analyzed.push({
        lineNumber,
        list: null,
        continuation: null,
        level: 0,
        parentIndentLength: null,
      });
      continue;
    }

    const supportedLine = supported.get(lineNumber);
    if (supportedLine) {
      // 祖先項目の文脈も含めて組み直します。通常行や空行を挟んだ
      // 入れ子でも、親項目の続き行を判定できるようにするためです。
      stack = [];
      for (const ancestor of supportedLine.ancestors) {
        if (!ancestor.parsed) continue;
        stack.push(
          listContext(
            ancestor.lineNumber,
            ancestor.parsed,
            stack[stack.length - 1]?.contentIndent ?? 0,
            stack.length,
          ),
        );
      }
      // 表示段数はインデント幅ではなく祖先項目の数で決めます。
      // 2スペースでも従来の4スペースでも、入れ子の深さ通りに表示されます。
      const level = stack.length;
      const parentIndentLength = stack[stack.length - 1]?.indentLength ?? null;
      stack.push(
        listContext(
          lineNumber,
          supportedLine.list,
          stack[stack.length - 1]?.contentIndent ?? 0,
          level,
        ),
      );
      analyzed.push({
        lineNumber,
        list: supportedLine.list,
        continuation: null,
        level,
        parentIndentLength,
      });
      continue;
    }

    if (line.text.trim() === "") {
      // Shift+Enter直後の空の続き行（スペースだけの行）も続き行です。
      // 空行として扱うと、入力を始めるまで行頭スペースがそのまま
      // 表示されて本文位置がずれます。続き行スペースの後ろにTabを
      // 打った行も同じで、装飾を外すと左余白が消えた分とタブ幅が
      // 相殺し、カーソルがほとんど進まないように見えます。
      const indent = /^( +)[\t ]*$/.exec(line.text)?.[1] ?? "";
      const contextIndex = indent.length === 0 ? -1 : findContinuationContext(stack, indent.length);
      if (contextIndex === -1) {
        stack = [];
        analyzed.push({
          lineNumber,
          list: null,
          continuation: null,
          level: 0,
          parentIndentLength: null,
        });
        continue;
      }
      const context = stack[contextIndex];
      // 続き行より深い項目の文脈は終わったものとして捨てます。
      stack = stack.slice(0, contextIndex + 1);
      const continuation = continuationInfo(context, indent.length);
      analyzed.push({
        lineNumber,
        list: null,
        continuation,
        level: continuation.level,
        parentIndentLength: null,
      });
      continue;
    }

    // リストらしく見えても対象記法として成立していない行は生テキストです。
    // 続き行の位置に合っていても、行頭スペースを隠したりしません。
    if (/^[ \t]*(?:[-*+]|\d+[.)])[ \t]/.test(line.text)) {
      stack = [];
      analyzed.push({
        lineNumber,
        list: null,
        continuation: null,
        level: 0,
        parentIndentLength: null,
      });
      continue;
    }

    const indentLength = /^ +/.exec(line.text)?.[0].length ?? 0;
    const contextIndex = indentLength === 0 ? -1 : findContinuationContext(stack, indentLength);
    if (contextIndex === -1) {
      stack = [];
      analyzed.push({
        lineNumber,
        list: null,
        continuation: null,
        level: 0,
        parentIndentLength: null,
      });
      continue;
    }
    const context = stack[contextIndex];
    stack = stack.slice(0, contextIndex + 1);
    const continuation = continuationInfo(context, indentLength);
    analyzed.push({
      lineNumber,
      list: null,
      continuation,
      level: continuation.level,
      parentIndentLength: null,
    });
  }

  Object.freeze(analyzed);
  analyzedCache.set(doc, analyzed);
  return analyzed;
}

/** 開いてよいURLか（http / httpsのみ）を判定します。 */
export function isOpenableUrl(text: string): boolean {
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
