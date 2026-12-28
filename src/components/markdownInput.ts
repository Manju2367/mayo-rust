import {
  EditorSelection,
  EditorState,
  Prec,
  type Extension,
  type Text,
  type Transaction,
} from "@codemirror/state";
import { ensureSyntaxTree, indentUnit } from "@codemirror/language";
import { EditorView, ViewPlugin, keymap, type Command } from "@codemirror/view";
import type { Tree } from "@lezer/common";
import { GFM, parser } from "@lezer/markdown";
import { openUrl } from "@tauri-apps/plugin-opener";

/**
 * .mdメモの入力補助です。Ctrl+Bの太字トグル、リストの自動継続、
 * Shift+Enterの続き行、Backspaceでのリスト解除、Tab / Shift+Tabの
 * インデント、番号リストの再ナンバリング、Ctrl+クリックでリンクを
 * 開く挙動をまとめます。
 * ライブ表示と一緒に有効化するため、.txtメモの挙動には影響しません。
 */

/**
 * 1か所の本文変更です。CodeMirrorのChangeSpecのうち、
 * このファイルで使う単純な形だけを表します。
 */
interface TextChange {
  from: number;
  to?: number;
  insert?: string;
}

/** ライブ表示用のMarkdownパーサです。GFMはチェックボックスと裸URLのために有効にします。 */
export const markdownParser = parser.configure([GFM]);

/** インデント1段分のスペース数です。 */
export const LIST_INDENT_SPACES = 4;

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

/** 次のリスト項目の行頭記号（インデント込み）を作ります。 */
function nextListMarker(list: ListLine, indent = list.indent): string {
  if (list.kind === "task") return `${indent}- [ ] `;
  if (list.kind === "ordered") return `${indent}${(list.number ?? 1) + 1}${list.delimiter} `;
  return `${indent}- `;
}

/** 行頭インデントを表示上の入れ子段数に直します（タブは1段）。 */
export function listIndentLevel(indent: string): number {
  let width = 0;
  for (const char of indent) width += char === "\t" ? LIST_INDENT_SPACES : 1;
  return Math.round(width / LIST_INDENT_SPACES);
}

/** 続き行の判定結果です。 */
export interface ContinuationLineInfo {
  /** 親リスト項目の行番号です。 */
  parentLineNumber: number;
  /** 行頭の半角スペースの数です（親項目の本文開始位置＋追加段数×4）。 */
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
function listContext(lineNumber: number, list: ListLine, shallowerIndent: number): ListContext {
  return {
    lineNumber,
    indentLength: list.indent.length,
    contentIndent: list.markerLength,
    level: listIndentLevel(list.indent),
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
 * 本文開始位置（インデント＋記号幅）か、そこから1段（4スペース）単位で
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
      analyzed.push({ lineNumber, list: null, continuation: null });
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
          ),
        );
      }
      stack.push(
        listContext(lineNumber, supportedLine.list, stack[stack.length - 1]?.contentIndent ?? 0),
      );
      analyzed.push({ lineNumber, list: supportedLine.list, continuation: null });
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
        analyzed.push({ lineNumber, list: null, continuation: null });
        continue;
      }
      const context = stack[contextIndex];
      // 続き行より深い項目の文脈は終わったものとして捨てます。
      stack = stack.slice(0, contextIndex + 1);
      analyzed.push({
        lineNumber,
        list: null,
        continuation: continuationInfo(context, indent.length),
      });
      continue;
    }

    // リストらしく見えても対象記法として成立していない行は生テキストです。
    // 続き行の位置に合っていても、行頭スペースを隠したりしません。
    if (/^[ \t]*(?:[-*+]|\d+[.)])[ \t]/.test(line.text)) {
      stack = [];
      analyzed.push({ lineNumber, list: null, continuation: null });
      continue;
    }

    const indentLength = /^ +/.exec(line.text)?.[0].length ?? 0;
    const contextIndex = indentLength === 0 ? -1 : findContinuationContext(stack, indentLength);
    if (contextIndex === -1) {
      stack = [];
      analyzed.push({ lineNumber, list: null, continuation: null });
      continue;
    }
    const context = stack[contextIndex];
    stack = stack.slice(0, contextIndex + 1);
    analyzed.push({
      lineNumber,
      list: null,
      continuation: continuationInfo(context, indentLength),
    });
  }

  analyzedCache.set(doc, analyzed);
  return analyzed;
}

/** 続き行の親リスト項目を返します。判定上、親は必ずリスト項目です。 */
function continuationParent(
  analyzed: AnalyzedListLine[],
  continuation: ContinuationLineInfo,
): ListLine {
  const parent = analyzed[continuation.parentLineNumber - 1]?.list;
  if (!parent) throw new Error("続き行の親リスト項目が見つかりません");
  return parent;
}

/** 指定した項目に属する続き行の行番号を、出現順に返します。 */
function continuationLineNumbers(analyzed: AnalyzedListLine[], parentLineNumber: number): number[] {
  return analyzed
    .filter((line) => line.continuation?.parentLineNumber === parentLineNumber)
    .map((line) => line.lineNumber);
}

/**
 * Enterでリストを継続します。
 * Shift+Enterの続き行に文字がある状態でEnterした場合は、親項目と
 * 同じ種類・同じ段の次の項目を挿入します。空の続き行でEnterした場合は、
 * 続き行のインデントを消して普通の空行に戻します。
 * 空の項目でEnterした場合は、インデントがあれば1段戻し、
 * なければ記号を消してリストを終了します。
 * リスト行・続き行でない・選択範囲がある・カーソルが記号や
 * 続き行のインデントより前にある場合は、falseを返して通常の改行に任せます。
 */
export const continueList: Command = (view) => {
  const { state } = view;
  const range = state.selection.main;
  if (!range.empty) return false;
  const line = state.doc.lineAt(range.from);
  const analyzed = analyzeListLines(state.doc);
  const list = analyzed[line.number - 1].list;
  if (!list) {
    const continuation = analyzed[line.number - 1].continuation;
    if (!continuation) return false;
    if (range.from < line.from + continuation.indentLength) return false;
    if (line.text.trim() === "") {
      // 空の続き行ではリスト項目にせず、インデントを消して空行に戻します。
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: "" },
        selection: { anchor: line.from },
        scrollIntoView: true,
      });
    } else {
      const parent = continuationParent(analyzed, continuation);
      const marker = nextListMarker(
        parent,
        parent.indent + " ".repeat(continuation.extraLevels * LIST_INDENT_SPACES),
      );
      const insert = `\n${marker}`;
      view.dispatch({
        changes: { from: range.from, insert },
        selection: { anchor: range.from + insert.length },
        scrollIntoView: true,
      });
    }
    return true;
  }
  if (range.from < line.from + list.markerLength) return false;

  if (list.content.trim() === "") {
    // 空の項目です。インデントを1段戻すか、記号を消して終了します。
    if (list.indent.length > 0) {
      const dedent = list.indent.endsWith("\t")
        ? 1
        : Math.min(LIST_INDENT_SPACES, list.indent.length);
      view.dispatch({
        changes: { from: line.from, to: line.from + dedent },
        selection: { anchor: range.from - dedent },
        scrollIntoView: true,
      });
    } else {
      view.dispatch({
        changes: { from: line.from, to: line.from + list.markerLength },
        selection: { anchor: line.from },
        scrollIntoView: true,
      });
    }
    return true;
  }

  const insert = `\n${nextListMarker(list)}`;
  view.dispatch({
    changes: { from: range.from, insert },
    selection: { anchor: range.from + insert.length },
    scrollIntoView: true,
  });
  return true;
};

/**
 * 続き行の行頭に入れるスペースを返します。
 * リスト項目の行では本文開始位置（インデント＋記号幅）に合わせ、
 * 既に続き行にいる場合はそのインデントを引き継ぎます。
 * 対象でなければnullです。
 */
function continuationIndent(analyzed: AnalyzedListLine[], lineNumber: number): string | null {
  const { list, continuation } = analyzed[lineNumber - 1];
  if (list) return " ".repeat(list.markerLength);
  return continuation ? " ".repeat(continuation.indentLength) : null;
}

/**
 * Shift+Enterで改行します。リスト項目内では続き行として
 * 本文開始位置に揃えたスペースを入れ、それ以外では通常の改行です。
 */
export const insertListContinuation: Command = (view) => {
  const { state } = view;
  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  const analyzed = analyzeListLines(state.doc);
  const list = analyzed[line.number - 1].list;
  const indent =
    range.empty && (!list || range.from >= line.from + list.markerLength)
      ? continuationIndent(analyzed, line.number)
      : null;
  const insert = indent === null ? "\n" : `\n${indent}`;
  view.dispatch({
    changes: { from: range.from, to: range.to, insert },
    selection: { anchor: range.from + insert.length },
    scrollIntoView: true,
  });
  return true;
};

/**
 * Backspaceでリストを解除します。
 * 項目の本文先頭では、空項目でも本文があっても、記号だけを消して
 * 通常行にします（項目のインデントは残します）。その項目の続き行は
 * 全部、インデントを消して平文に戻します。続き行がリストの文脈に
 * 残ると、解除した行の下で表示だけ続き行のままになるためです。
 * 続き行の本文先頭では、その行以降の同じ項目の続き行を全部平文に
 * 戻します。それより前の続き行は続き行のままです。
 * 選択範囲がある・対象外の場合はfalseを返して通常の削除に任せます。
 */
export const removeListMarker: Command = (view) => {
  const { state } = view;
  const range = state.selection.main;
  if (!range.empty) return false;
  const line = state.doc.lineAt(range.from);
  const analyzed = analyzeListLines(state.doc);
  const { list, continuation } = analyzed[line.number - 1];

  /** 続き行の行頭スペースを消して平文に戻す変更を作ります。 */
  function plainChanges(lineNumbers: number[]): TextChange[] {
    return lineNumbers.map((lineNumber) => {
      const target = state.doc.line(lineNumber);
      const indentLength = analyzed[lineNumber - 1].continuation?.indentLength ?? 0;
      return { from: target.from, to: target.from + indentLength };
    });
  }

  if (list) {
    if (range.from !== line.from + list.markerLength) return false;
    view.dispatch({
      changes: [
        { from: line.from + list.indent.length, to: range.from },
        ...plainChanges(continuationLineNumbers(analyzed, line.number)),
      ],
      selection: { anchor: line.from + list.indent.length },
      scrollIntoView: true,
    });
    return true;
  }

  if (continuation && range.from === line.from + continuation.indentLength) {
    const laterLines = continuationLineNumbers(analyzed, continuation.parentLineNumber).filter(
      (lineNumber) => lineNumber >= line.number,
    );
    view.dispatch({
      changes: plainChanges(laterLines),
      selection: { anchor: line.from },
      scrollIntoView: true,
    });
    return true;
  }

  return false;
};

/**
 * リスト行・続き行の本文開始位置を返します。対象外の行ではnullです。
 * 記号領域と続き行インデントは固定幅の余白で表示され、その中では
 * カーソル位置が変わっても見た目の位置が変わりません。
 */
function listContentStart(
  doc: Text,
  analyzed: AnalyzedListLine[],
  lineNumber: number,
): number | null {
  const line = doc.line(lineNumber);
  const { list, continuation } = analyzed[lineNumber - 1];
  if (list) return line.from + list.markerLength;
  if (continuation) return line.from + continuation.indentLength;
  return null;
}

/**
 * ←キーで、リスト記号や続き行インデントの中を1文字ずつ進まずに
 * 前の行末へ移動します。カーソル行では記号が通常テキストとして
 * 見えるため、そのままでは記号の中に入っても見た目が動かず、
 * 押しても何も起きていないように見えます。本文先頭・記号の中・
 * 行頭のどこからでも、1回で前の行末へ行きます。先頭行では行頭へ
 * 寄せます。選択範囲がある・対象外の場合は通常の移動に任せます。
 */
export const moveLeftAcrossListMarker: Command = (view) => {
  const { state } = view;
  const range = state.selection.main;
  if (!range.empty) return false;
  const line = state.doc.lineAt(range.from);
  const contentStart = listContentStart(state.doc, analyzeListLines(state.doc), line.number);
  if (contentStart === null || range.from > contentStart) return false;
  const target = line.number > 1 ? state.doc.line(line.number - 1).to : line.from;
  if (target === range.from) return true;
  view.dispatch({ selection: { anchor: target }, scrollIntoView: true });
  return true;
};

/**
 * →キーで、記号や続き行インデントの中にいるカーソルを本文先頭へ
 * 1回で移動します（←の逆向きです）。
 * 行末から次行がリスト行・続き行の場合も、次行の行頭で止まらず
 * 本文先頭へ直接行きます。行頭に止まると見た目は本文先頭にいるのに
 * 次の→が隠れた記号・インデントを飛ぶだけになり、動いていないように
 * 見えるためです。対象外は通常の移動に任せます。
 */
export const moveRightAcrossListMarker: Command = (view) => {
  const { state } = view;
  const range = state.selection.main;
  if (!range.empty) return false;
  const line = state.doc.lineAt(range.from);
  const analyzed = analyzeListLines(state.doc);
  const contentStart = listContentStart(state.doc, analyzed, line.number);
  if (contentStart !== null && range.from < contentStart) {
    view.dispatch({ selection: { anchor: contentStart }, scrollIntoView: true });
    return true;
  }
  if (range.from === line.to && line.number < state.doc.lines) {
    const nextContentStart = listContentStart(state.doc, analyzed, line.number + 1);
    if (nextContentStart !== null) {
      view.dispatch({ selection: { anchor: nextContentStart }, scrollIntoView: true });
      return true;
    }
  }
  return false;
};

/**
 * 項目全体の最終行を返します。項目行・その続き行に加え、入れ子の
 * 項目とその続き行まで含みます。同段・浅い段の項目、親項目の続き行、
 * 通常行・空行が来たらそこで終わります。
 */
function itemBlockEnd(analyzed: AnalyzedListLine[], itemLineNumber: number): number {
  const item = analyzed[itemLineNumber - 1].list;
  if (!item) return itemLineNumber;
  let end = itemLineNumber;
  for (let lineNumber = itemLineNumber + 1; lineNumber <= analyzed.length; lineNumber += 1) {
    const { list, continuation } = analyzed[lineNumber - 1];
    if (list) {
      if (list.indent.length <= item.indent.length) break;
    } else if (continuation) {
      // 親項目（この項目より上）の続き行は、この項目の全体には含めません。
      if (continuation.parentLineNumber < itemLineNumber) break;
    } else {
      break;
    }
    end = lineNumber;
  }
  return end;
}

/**
 * Tab / Shift+Tabで1行分を増減する量です。
 * 正なら行頭へ入れる半角スペース数、負なら行頭から消す文字数です。
 * リスト文脈の1段は常に半角スペース4つで、タブ文字は入れません。
 * 通常行だけは従来通りタブ文字を入れるため、この対象にはしません。
 */
type IndentTargets = Map<number, number>;

/** 行頭の空白を1段分（タブ1個、または半角スペース最大4個）消す文字数を返します。 */
function outdentWidth(text: string): number {
  let width = 0;
  let length = 0;
  for (const char of text) {
    if (char === "\t") {
      if (width > 0) break;
      return 1;
    }
    if (char !== " " || width >= LIST_INDENT_SPACES) break;
    width += 1;
    length += 1;
  }
  return length;
}

/**
 * 項目全体（項目行＋続き行全部と、入れ子の項目）を増減する対象に加えます。
 * 項目行でTab / Shift+Tabしたときと、複数行選択に項目行が含まれるときに使います。
 * 戻す幅は項目のインデントに合わせます（タブ終わりなら1文字、
 * スペースなら最大で1段分）。最上位の項目では全体を動かしません。
 * 既に対象に入っている行は、親項目の全体に含まれる入れ子などを
 * 二重に増減しないよう上書きしません。
 */
function addItemBlockTargets(
  doc: Text,
  analyzed: AnalyzedListLine[],
  itemLineNumber: number,
  direction: 1 | -1,
  targets: IndentTargets,
): void {
  const item = analyzed[itemLineNumber - 1].list;
  if (!item || targets.has(itemLineNumber)) return;
  const dedent = item.indent.endsWith("\t") ? 1 : Math.min(LIST_INDENT_SPACES, item.indent.length);
  const endLineNumber = itemBlockEnd(analyzed, itemLineNumber);
  for (let lineNumber = itemLineNumber; lineNumber <= endLineNumber; lineNumber += 1) {
    if (targets.has(lineNumber)) continue;
    if (direction === 1) {
      targets.set(lineNumber, LIST_INDENT_SPACES);
    } else if (item.indent.length === 0) {
      // 最上位では項目全体を動かさず、続き行だけが浅くなることも防ぎます。
      targets.set(lineNumber, 0);
    } else {
      const leadingWhitespace = /^[ \t]*/.exec(doc.line(lineNumber).text)?.[0].length ?? 0;
      targets.set(lineNumber, -Math.min(dedent, leadingWhitespace));
    }
  }
}

/**
 * 続き行1行だけを増減する対象に加えます。項目行は動かしません。
 * 深くするときは1段分（4スペース）を足し、浅くするときは追加段を
 * 1段戻します。追加段がない続き行を浅くすると、親項目のインデント位置まで
 * 戻して平文（または親項目の続き行位置）にします。
 */
function addContinuationTarget(
  analyzed: AnalyzedListLine[],
  lineNumber: number,
  direction: 1 | -1,
  targets: IndentTargets,
): void {
  if (targets.has(lineNumber)) return;
  const continuation = analyzed[lineNumber - 1].continuation;
  if (!continuation) return;
  if (direction === 1) {
    targets.set(lineNumber, LIST_INDENT_SPACES);
    return;
  }
  const remove =
    continuation.extraLevels > 0
      ? LIST_INDENT_SPACES
      : continuation.indentLength - continuation.outdentIndentLength;
  targets.set(lineNumber, -remove);
}

/** 通常行1行を複数行選択のインデント対象に加えます。空行は対象にしません。 */
function addPlainLineTarget(
  doc: Text,
  lineNumber: number,
  direction: 1 | -1,
  targets: IndentTargets,
): void {
  if (targets.has(lineNumber)) return;
  const line = doc.line(lineNumber);
  if (line.text.trim() === "") {
    targets.set(lineNumber, 0);
    return;
  }
  targets.set(lineNumber, direction === 1 ? LIST_INDENT_SPACES : -outdentWidth(line.text));
}

/** 対象行の増減をまとめて適用し、選択位置を変更後の同じ文字へ移します。 */
function applyIndentTargets(view: EditorView, targets: IndentTargets): boolean {
  const { state } = view;
  const changes: TextChange[] = [];
  const lineDeltas: { from: number; delta: number }[] = [];
  for (const [lineNumber, delta] of [...targets].sort(([a], [b]) => a - b)) {
    if (delta === 0) continue;
    const line = state.doc.line(lineNumber);
    changes.push(
      delta > 0
        ? { from: line.from, insert: " ".repeat(delta) }
        : { from: line.from, to: line.from - delta },
    );
    lineDeltas.push({ from: line.from, delta });
  }
  if (changes.length === 0) return true;

  function mapPosition(position: number): number {
    let mapped = position;
    for (const { from, delta } of lineDeltas) {
      if (delta > 0) {
        if (from <= position) mapped += delta;
      } else if (position >= from - delta) {
        mapped += delta;
      } else if (position > from) {
        // 消えるインデントの中にいた位置は、行頭へ寄せます。
        mapped -= position - from;
      }
    }
    return mapped;
  }

  view.dispatch({
    changes,
    selection: EditorSelection.create(
      state.selection.ranges.map((range) =>
        EditorSelection.range(mapPosition(range.anchor), mapPosition(range.head)),
      ),
      state.selection.mainIndex,
    ),
    scrollIntoView: true,
  });
  return true;
}

/** 選択範囲に含まれる行番号を返します。行頭で終わる選択はその行を含めません。 */
function selectedLineNumbers(state: EditorState): number[] {
  const lineNumbers = new Set<number>();
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number;
    let last = state.doc.lineAt(range.to).number;
    if (range.to > range.from && range.to === state.doc.line(last).from) last -= 1;
    for (let lineNumber = first; lineNumber <= last; lineNumber += 1) {
      lineNumbers.add(lineNumber);
    }
  }
  return [...lineNumbers].sort((a, b) => a - b);
}

/**
 * 複数行選択のTab / Shift+Tabです。選択行ごとに同じ共通処理を通します。
 * 項目行が含まれればその項目全体（続き行・入れ子含む）を増減し、
 * 続き行だけの選択では選択した続き行それぞれを1段増減します。
 * 通常行も1段分（4スペース）で増減し、タブ文字は入れません。
 */
function indentSelectedLines(view: EditorView, direction: 1 | -1): boolean {
  const { state } = view;
  const analyzed = analyzeListLines(state.doc);
  const lineNumbers = selectedLineNumbers(state);
  const targets: IndentTargets = new Map();

  // 先に項目全体を対象にし、続き行が単体として二重に動かないようにします。
  for (const lineNumber of lineNumbers) {
    if (analyzed[lineNumber - 1].list) {
      addItemBlockTargets(state.doc, analyzed, lineNumber, direction, targets);
    }
  }
  for (const lineNumber of lineNumbers) {
    if (targets.has(lineNumber)) continue;
    if (analyzed[lineNumber - 1].continuation) {
      addContinuationTarget(analyzed, lineNumber, direction, targets);
    } else {
      addPlainLineTarget(state.doc, lineNumber, direction, targets);
    }
  }
  return applyIndentTargets(view, targets);
}

/** 選択が複数行にまたがるか、複数範囲あるかを判定します。 */
function selectionCoversLines(state: EditorState): boolean {
  if (state.selection.ranges.length > 1) return true;
  const { from, to } = state.selection.main;
  return state.doc.lineAt(from).number !== state.doc.lineAt(to).number;
}

/**
 * Tab / Shift+Tabの共通処理です。経路は次の通りで、リスト文脈では
 * 一貫して1段＝半角スペース4つのインデント増減として扱います。
 *
 * - 項目行（単一行）: 項目全体を1段増減
 * - 続き行（単一行）: その行だけを1段増減。項目行は動かさない
 * - リスト直下の行頭でTab: 続き行インデント（本文開始位置に揃えた
 *   スペース）を入れる。もう一度Tabすると続き行としてその行だけ深くなる
 * - 複数行選択: 選択行を共通処理で増減。項目行は項目全体へ広げる
 * - 通常行（単一行）: falseを返し、従来のタブ文字挿入に任せる
 */
function handleTab(view: EditorView, direction: 1 | -1): boolean {
  const { state } = view;
  if (selectionCoversLines(state)) return indentSelectedLines(view, direction);

  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  const analyzed = analyzeListLines(state.doc);
  const { list, continuation } = analyzed[line.number - 1];
  const targets: IndentTargets = new Map();
  if (list) {
    addItemBlockTargets(state.doc, analyzed, line.number, direction, targets);
    return applyIndentTargets(view, targets);
  }
  if (continuation) {
    addContinuationTarget(analyzed, line.number, direction, targets);
    return applyIndentTargets(view, targets);
  }

  // リストの直下の行頭です。直前の行が項目か続き行なら、その文脈の
  // 続き行インデントを入れます。既に字下げされている行や、空行・
  // 通常行を挟んだ行は対象にしません（続き行として判定されないため）。
  if (
    direction === 1 &&
    range.empty &&
    range.from === line.from &&
    line.number > 1 &&
    !/^[ \t]/.test(line.text)
  ) {
    const previous = analyzed[line.number - 2];
    const indentLength = previous.list?.markerLength ?? previous.continuation?.indentLength;
    if (indentLength !== undefined) {
      const insert = " ".repeat(indentLength);
      view.dispatch({
        changes: { from: line.from, insert },
        selection: { anchor: line.from + insert.length },
        scrollIntoView: true,
      });
      return true;
    }
  }
  return false;
}

/** Tabでインデントします。詳細はhandleTabの経路表を参照してください。 */
export const indentList: Command = (view) => handleTab(view, 1);

/** Shift+Tabでインデントを戻します。詳細はhandleTabの経路表を参照してください。 */
export const outdentList: Command = (view) => handleTab(view, -1);

/**
 * 指定範囲の番号リストを振り直す変更を作ります。
 * 同じ親項目の下で同じ段に連続している項目だけを1つのリストとして扱い、
 * 開始番号は維持して後続を連番に直します。区切り文字（. か )）が
 * 変わると別のリストになるため、開始番号を維持して触りません。
 * 番号の桁数（先行ゼロ）は項目ごとに保ち、桁数が変わる項目では
 * 続き行のインデントも同じだけ増減して本文位置を保ちます。
 *
 * 連続の判定は続き行判定（analyzeListLines）に合わせます。
 * 項目の続き行と入れ子の項目を挟んでも同じ段の連続は続きますが、
 * 通常行・空行・別種類のリスト（箇条書き・チェックボックス）を
 * 同じ段に挟んだら別のリストとして触りません。親項目の続き行を
 * 挟んだ入れ子の番号リストも、文脈が閉じているため別のリストです。
 * 親項目が違う入れ子の番号リスト同士も別のリストです。
 */
export function orderedListRenumberChanges(
  doc: Text,
  analyzed: AnalyzedListLine[],
  firstLineNumber: number,
  lastLineNumber: number,
): TextChange[] {
  interface GroupState {
    kind: ListLine["kind"];
    /** 番号リストの区切り文字です。変わると別のリストになります。 */
    delimiter?: string;
    /** 次の項目に振る番号です。 */
    nextNumber: number;
  }
  const changes: TextChange[] = [];
  // 親項目の行番号と段（インデント文字数）ごとに、現在のリストを持ちます。
  const groups = new Map<string, GroupState>();
  const stack: { lineNumber: number; indentLength: number }[] = [];

  for (let lineNumber = firstLineNumber; lineNumber <= lastLineNumber; lineNumber += 1) {
    const { list, continuation } = analyzed[lineNumber - 1];
    if (continuation) {
      while (
        stack.length > 0 &&
        stack[stack.length - 1].lineNumber !== continuation.parentLineNumber
      ) {
        stack.pop();
      }
      // 親項目の続き行が来たら、その下の入れ子リストは終わりです。
      for (const key of [...groups.keys()]) {
        if (key.startsWith(`${continuation.parentLineNumber}:`)) groups.delete(key);
      }
      continue;
    }
    if (!list) {
      stack.length = 0;
      groups.clear();
      continue;
    }

    while (stack.length > 0 && stack[stack.length - 1].indentLength >= list.indent.length) {
      stack.pop();
    }
    const parentLineNumber = stack[stack.length - 1]?.lineNumber ?? 0;
    const key = `${parentLineNumber}:${list.indent.length}`;
    const group = groups.get(key);
    if (!group || group.kind !== list.kind || group.delimiter !== list.delimiter) {
      // 新しいリストです。開始番号はそのまま維持します。
      groups.set(key, {
        kind: list.kind,
        delimiter: list.delimiter,
        nextNumber: (list.number ?? 0) + 1,
      });
    } else if (list.kind === "ordered") {
      const expected = group.nextNumber;
      group.nextNumber += 1;
      // 10桁以上になるとリストとして成立しなくなるため、その項目は触りません。
      if (list.number !== expected && expected <= 999999999) {
        const line = doc.line(lineNumber);
        const numberFrom = line.from + list.indent.length;
        const numberLength = list.numberLength ?? String(list.number).length;
        const insert = String(expected).padStart(numberLength, "0");
        changes.push({ from: numberFrom, to: numberFrom + numberLength, insert });
        // 桁数が変わったら、続き行のインデントも合わせて本文位置を保ちます。
        const delta = insert.length - numberLength;
        if (delta !== 0) {
          for (const targetLineNumber of continuationLineNumbers(analyzed, lineNumber)) {
            const target = doc.line(targetLineNumber);
            changes.push(
              delta > 0
                ? { from: target.from, insert: " ".repeat(delta) }
                : { from: target.from, to: target.from - delta },
            );
          }
        }
      }
    }
    stack.push({ lineNumber, indentLength: list.indent.length });
  }

  return changes.sort((a, b) => (a.from ?? 0) - (b.from ?? 0));
}

/**
 * 番号がずれる操作の後で、触れたリストの範囲だけを振り直します。
 * Enter継続・項目の挿入や削除・インデント変更・貼り付けなど、
 * 変更の種類を問わず同じトランザクションに含めるため、undoは
 * 操作と振り直しをまとめて戻します。undo / redo自体では振り直さず、
 * 元の番号のまま戻せるようにします。IME変換中の変更でも振り直しません。
 * リスト行・続き行に触れていない変更（離れた通常行の編集など）では
 * 何もしません。メモを開いただけでは本文を書き換えません。
 */
function renumberOrderedLists(
  transaction: Transaction,
): Transaction | readonly [Transaction, { changes: TextChange[]; sequential: true }] {
  if (
    !transaction.docChanged ||
    transaction.isUserEvent("undo") ||
    transaction.isUserEvent("redo") ||
    transaction.isUserEvent("input.type.compose")
  ) {
    return transaction;
  }

  const newDoc = transaction.newDoc;
  const analyzed = analyzeListLines(newDoc);
  const touchedLineNumbers = new Set<number>();
  transaction.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    const first = newDoc.lineAt(fromB).number;
    const last = newDoc.lineAt(toB).number;
    for (let lineNumber = first; lineNumber <= last; lineNumber += 1) {
      touchedLineNumbers.add(lineNumber);
    }
  });
  if (touchedLineNumbers.size === 0) return transaction;

  const touchesList = (lines: AnalyzedListLine[], lineNumbers: Iterable<number>) =>
    [...lineNumbers].some((lineNumber) => {
      const line = lines[lineNumber - 1];
      return line !== undefined && (line.list !== null || line.continuation !== null);
    });

  if (!touchesList(analyzed, touchedLineNumbers)) {
    // 変更後の行が通常行でも、項目の削除や解除のように変更前が
    // リストだった場合は、周りのリストを振り直す対象にします。
    const oldDoc = transaction.startState.doc;
    const oldAnalyzed = analyzeListLines(oldDoc);
    const oldTouchedLineNumbers = new Set<number>();
    transaction.changes.iterChangedRanges((fromA, toA) => {
      const first = oldDoc.lineAt(fromA).number;
      const last = oldDoc.lineAt(toA).number;
      for (let lineNumber = first; lineNumber <= last; lineNumber += 1) {
        oldTouchedLineNumbers.add(lineNumber);
      }
    });
    if (!touchesList(oldAnalyzed, oldTouchedLineNumbers)) return transaction;
  }

  // 触れた行を含むリストの塊全体へ範囲を広げます。塊の先頭から
  // 数えることで、開始番号を維持したまま連番に直せます。
  let firstLineNumber = Math.min(...touchedLineNumbers);
  let lastLineNumber = Math.max(...touchedLineNumbers);
  const isListLine = (lineNumber: number) => {
    const line = analyzed[lineNumber - 1];
    return line.list !== null || line.continuation !== null;
  };
  while (firstLineNumber > 1 && isListLine(firstLineNumber - 1)) firstLineNumber -= 1;
  while (lastLineNumber < newDoc.lines && isListLine(lastLineNumber + 1)) lastLineNumber += 1;

  const changes = orderedListRenumberChanges(newDoc, analyzed, firstLineNumber, lastLineNumber);
  if (changes.length === 0) return transaction;
  return [transaction, { changes, sequential: true }];
}

/**
 * Ctrl+Bで太字をトグルします。
 * 選択範囲を ** で囲み、既に太字なら外します。
 * 選択がなければ空の **** を入れてカーソルを中央に置きます。
 */
export const toggleBold: Command = (view) => {
  const { state } = view;
  const spec = state.changeByRange((range) => {
    const doc = state.doc;
    if (range.empty) {
      const before = doc.sliceString(Math.max(0, range.from - 2), range.from);
      const after = doc.sliceString(range.from, range.from + 2);
      if (before === "**" && after === "**") {
        return {
          changes: [
            { from: range.from - 2, to: range.from },
            { from: range.from, to: range.from + 2 },
          ],
          range: EditorSelection.cursor(range.from - 2),
        };
      }
      return {
        changes: { from: range.from, insert: "****" },
        range: EditorSelection.cursor(range.from + 2),
      };
    }

    const selected = doc.sliceString(range.from, range.to);
    if (selected.length >= 4 && selected.startsWith("**") && selected.endsWith("**")) {
      return {
        changes: [
          { from: range.from, to: range.from + 2 },
          { from: range.to - 2, to: range.to },
        ],
        range: EditorSelection.range(range.from, range.to - 4),
      };
    }
    const before = doc.sliceString(Math.max(0, range.from - 2), range.from);
    const after = doc.sliceString(range.to, range.to + 2);
    if (before === "**" && after === "**") {
      return {
        changes: [
          { from: range.from - 2, to: range.from },
          { from: range.to, to: range.to + 2 },
        ],
        range: EditorSelection.range(range.from - 2, range.to - 2),
      };
    }
    return {
      changes: [
        { from: range.from, insert: "**" },
        { from: range.to, insert: "**" },
      ],
      range: EditorSelection.range(range.from + 2, range.to + 2),
    };
  });
  view.dispatch({ ...spec, scrollIntoView: true });
  return true;
};

/** 開いてよいURLか（http / httpsのみ）を判定します。 */
export function isOpenableUrl(text: string): boolean {
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * 指定位置にあるリンクのURLを返します。
 * Markdownリンク [文字](URL) と裸URLの両方に対応し、
 * http / https以外（相対パスや他スキーム）はnullを返します。
 */
export function findLinkUrlAt(state: EditorState, position: number): string | null {
  const tree = ensureSyntaxTree(state, state.doc.length, 5000);
  if (!tree) return null;
  let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(position, 1);
  while (node) {
    if (node.name === "Link") {
      const urlNode = node.getChild("URL");
      if (urlNode) {
        const url = state.doc.sliceString(urlNode.from, urlNode.to);
        return isOpenableUrl(url) ? url : null;
      }
      return null;
    }
    if (node.name === "URL" && node.parent?.name !== "Link") {
      // 裸URLです。文末の句読点などはリンクに含めません（装飾側と同じ扱い）。
      let end = node.to;
      while (
        end > node.from &&
        "。、！？）」』】,.!?;:".includes(state.doc.sliceString(end - 1, end))
      ) {
        end -= 1;
      }
      if (position > end) return null;
      const url = state.doc.sliceString(node.from, end);
      return isOpenableUrl(url) ? url : null;
    }
    node = node.parent;
  }
  return null;
}

/** URLを既定のブラウザで開きます。Tauri外（開発時のブラウザ表示）では新規タブに落とします。 */
async function openExternalUrl(url: string): Promise<void> {
  try {
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

/**
 * マウスイベントの位置にあるリンクのURLを返します。
 * リンク装飾は開けるURLをdata属性に持っているため、まずイベント対象の
 * 要素から直接読みます。Markdownリンクは記号部分が隠れて表示され、
 * 座標やDOM位置からの変換では隠れた範囲の外に着地してリンク外と
 * 判定されることがあるため、位置変換は最後の手段にします。
 */
export function findLinkUrlAtEvent(view: EditorView, event: MouseEvent): string | null {
  const target = event.target;
  if (target instanceof Element) {
    const linkElement = target.closest(".memo-md-link");
    if (linkElement && view.dom.contains(linkElement)) {
      const url = linkElement.getAttribute("data-link-url");
      if (url && isOpenableUrl(url)) return url;
      const position = view.posAtDOM(linkElement, 0);
      const urlAtPosition = findLinkUrlAt(view.state, position);
      if (urlAtPosition) return urlAtPosition;
    }
  }
  const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (position === null) return null;
  return findLinkUrlAt(view.state, position);
}

/** リンクのホバー状態が変わったときに呼ばれるコールバックです。 */
export type LinkHoverHandler = (url: string | null) => void;

/**
 * Ctrl+クリック（macOSではCmd+クリック）でリンクを開き、
 * ホバー中のリンクURLを通知します。
 * Ctrlを押している間だけポインターカーソルにし、通常クリックは
 * カーソル移動のままにします。
 */
function linkMouseHandler(onHoverLink?: LinkHoverHandler): Extension {
  let hoveredUrl: string | null = null;
  let modifierDown = false;
  let lastView: EditorView | null = null;

  function update(view: EditorView, url: string | null) {
    lastView = view;
    if (url !== hoveredUrl) {
      hoveredUrl = url;
      onHoverLink?.(url);
    }
    view.dom.classList.toggle("memo-link-pointer", modifierDown && hoveredUrl !== null);
  }

  const handlers = EditorView.domEventHandlers({
    mousedown(event, view) {
      if (!(event.ctrlKey || event.metaKey) || event.button !== 0) return false;
      const url = findLinkUrlAtEvent(view, event);
      if (!url) return false;
      event.preventDefault();
      void openExternalUrl(url);
      return true;
    },
    mousemove(event, view) {
      modifierDown = event.ctrlKey || event.metaKey;
      const target = event.target;
      const onLink = target instanceof Element && target.closest(".memo-md-link") !== null;
      // リンク上でもホバー中でもない移動では、判定を省きます。
      if (!onLink && hoveredUrl === null) {
        view.dom.classList.remove("memo-link-pointer");
        return false;
      }
      update(view, onLink ? findLinkUrlAtEvent(view, event) : null);
      return false;
    },
    mouseleave(_event, view) {
      modifierDown = false;
      update(view, null);
      return false;
    },
    keydown(event, view) {
      if (event.key === "Control" || event.key === "Meta") {
        modifierDown = true;
        update(view, hoveredUrl);
      }
      return false;
    },
    keyup(event, view) {
      if (event.key === "Control" || event.key === "Meta") {
        modifierDown = false;
        update(view, hoveredUrl);
      }
      return false;
    },
    blur(_event, view) {
      modifierDown = false;
      update(view, null);
      return false;
    },
  });

  // エディタにフォーカスがないままCtrlを押した場合もポインターを切り替えます。
  const modifierWatcher = ViewPlugin.fromClass(
    class {
      private readonly onKeyDown = (event: KeyboardEvent) => {
        if ((event.key === "Control" || event.key === "Meta") && lastView) {
          modifierDown = true;
          update(lastView, hoveredUrl);
        }
      };
      private readonly onKeyUp = (event: KeyboardEvent) => {
        if ((event.key === "Control" || event.key === "Meta") && lastView) {
          modifierDown = false;
          update(lastView, hoveredUrl);
        }
      };
      private readonly onWindowBlur = () => {
        modifierDown = false;
        if (lastView) update(lastView, null);
      };

      constructor() {
        window.addEventListener("keydown", this.onKeyDown);
        window.addEventListener("keyup", this.onKeyUp);
        window.addEventListener("blur", this.onWindowBlur);
      }

      destroy() {
        window.removeEventListener("keydown", this.onKeyDown);
        window.removeEventListener("keyup", this.onKeyUp);
        window.removeEventListener("blur", this.onWindowBlur);
      }
    },
  );

  return [handlers, modifierWatcher];
}

/** 入力補助の拡張一式です。ライブ表示と一緒に有効化します。 */
export function markdownInput(onHoverLink?: LinkHoverHandler): Extension {
  return [
    // インデントの単位は半角スペース4つです（リストの入れ子に合わせます）。
    indentUnit.of(" ".repeat(LIST_INDENT_SPACES)),
    EditorState.transactionFilter.of(renumberOrderedLists),
    Prec.highest(
      keymap.of([
        { key: "Mod-b", run: toggleBold, preventDefault: true },
        { key: "Enter", run: continueList },
        { key: "Shift-Enter", run: insertListContinuation },
        { key: "Backspace", run: removeListMarker },
        { key: "ArrowLeft", run: moveLeftAcrossListMarker },
        { key: "ArrowRight", run: moveRightAcrossListMarker },
        { key: "Tab", run: indentList },
        { key: "Shift-Tab", run: outdentList },
      ]),
    ),
    linkMouseHandler(onHoverLink),
  ];
}
