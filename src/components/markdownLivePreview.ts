import type { EditorState, Extension, Range } from "@codemirror/state";
import { Language, defineLanguageFacet, syntaxTree } from "@codemirror/language";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import { GFM, parser } from "@lezer/markdown";
import type { SyntaxNode } from "@lezer/common";
import {
  LIST_INDENT_SPACES,
  isOpenableUrl,
  markdownInput,
  parseListLine,
  type LinkHoverHandler,
} from "./markdownInput";

/**
 * ライブ表示用のMarkdownパーサです。
 * コードブロック内の言語判定などは不要なため、lang-markdownのラッパーは使わず
 * lezerのパーサを直接使います（バンドル増分を抑えるため）。
 * GFMはチェックボックスと裸URLの自動リンク化のために有効にします。
 */
const markdownLanguage = new Language(
  defineLanguageFacet(),
  parser.configure([GFM]),
  [],
  "markdown",
);

/**
 * 箇条書きの「-」の代わりに表示する丸です。
 * 文字の「•」は細く記号っぽく見えるため、CSSで描いた丸にします。
 * フォントが等幅でないため、丸は固定幅の領域（スロット）に入れ、
 * 本文の開始位置がスペース幅に左右されないようにします。
 * 入れ子の段でも同じ丸を使います。
 */
class BulletWidget extends WidgetType {
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "memo-md-marker-slot memo-md-bullet";
    span.setAttribute("aria-hidden", "true");
    return span;
  }

  eq(other: WidgetType): boolean {
    return other instanceof BulletWidget;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/** チェックボックスです。クリックで本文の [ ] / [x] を切り替えます。 */
class CheckboxWidget extends WidgetType {
  constructor(
    private readonly checked: boolean,
    /** チェック状態を表す1文字（空白か x）の位置です。- [] の場合は ] の位置で、x を挿入します。 */
    private readonly statePosition: number,
    private readonly insertState: boolean = false,
  ) {
    super();
  }

  toDOM(view: EditorView): HTMLElement {
    const slot = document.createElement("span");
    slot.className = "memo-md-marker-slot";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "memo-md-checkbox";
    checkbox.checked = this.checked;
    checkbox.tabIndex = -1;
    checkbox.setAttribute("aria-label", this.checked ? "完了済み" : "未完了");
    checkbox.addEventListener("mousedown", (event) => {
      // カーソル移動で生テキスト表示に切り替わる前に、チェックだけを切り替えます。
      event.preventDefault();
      event.stopPropagation();
      view.dispatch({
        changes: this.insertState
          ? { from: this.statePosition, insert: "x" }
          : {
              from: this.statePosition,
              to: this.statePosition + 1,
              insert: this.checked ? " " : "x",
            },
      });
    });
    slot.appendChild(checkbox);
    return slot;
  }

  eq(other: WidgetType): boolean {
    return (
      other instanceof CheckboxWidget &&
      other.checked === this.checked &&
      other.statePosition === this.statePosition &&
      other.insertState === this.insertState
    );
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/**
 * 空のリスト項目で、カーソル行の生記号を表示する部品です。
 * 記号をテキストのまま固定幅領域に入れると、カーソルが記号テキストの
 * 直後（領域の途中）に置かれて本文位置とずれます。部品に置き換えると
 * カーソルは領域の右端＝本文開始位置に来ます。入力を始めると
 * 通常の生記号表示に戻ります。
 */
class RawMarkerWidget extends WidgetType {
  constructor(private readonly text: string) {
    super();
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "memo-md-marker memo-md-marker-slot";
    span.textContent = this.text;
    return span;
  }

  eq(other: WidgetType): boolean {
    return other instanceof RawMarkerWidget && other.text === this.text;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

/** 描画しない記法のサブツリーです。中身の強調なども装飾しません。 */
const skippedNodes = new Set([
  "FencedCode",
  "CodeBlock",
  "Table",
  "Image",
  "HTMLBlock",
  "Autolink",
]);

/**
 * 本文と選択範囲から、ライブ表示の装飾を作ります。
 * 記号の出し入れはハイブリッド型で、行頭記号はカーソル行だけ、
 * 太字・コード・リンクの記号は要素内にカーソルがあるときだけ表示します。
 */
export function buildMarkdownDecorations(state: EditorState): {
  decorations: DecorationSet;
  atomicRanges: DecorationSet;
} {
  const doc = state.doc;
  const decorations: Range<Decoration>[] = [];
  const atomic: Range<Decoration>[] = [];

  const activeLines = new Set<number>();
  for (const range of state.selection.ranges) {
    const firstLine = doc.lineAt(range.from).number;
    const lastLine = doc.lineAt(range.to).number;
    for (let line = firstLine; line <= lastLine; line += 1) activeLines.add(line);
  }
  const selectionIntersects = (from: number, to: number) =>
    state.selection.ranges.some((range) => range.from <= to && range.to >= from);
  const isActiveLine = (position: number) => activeLines.has(doc.lineAt(position).number);

  /** 記号範囲を隠し、矢印キーでまとめて飛ばせるようにします。 */
  function hide(from: number, to: number) {
    if (from >= to) return;
    const decoration = Decoration.replace({});
    decorations.push(decoration.range(from, to));
    atomic.push(decoration.range(from, to));
  }

  function mark(from: number, to: number, className: string) {
    if (from >= to) return;
    decorations.push(Decoration.mark({ class: className }).range(from, to));
  }

  /**
   * リンクの表示テキストを装飾します。開けるURLはdata属性にも持たせ、
   * ホバー・クリック判定が座標やDOM位置の変換に依存しないようにします
   * （記号が隠れたMarkdownリンクでは、位置変換がリンク外に着地して
   * 判定が外れることがあるためです）。
   */
  function markLink(from: number, to: number, url: string | null) {
    if (from >= to) return;
    const spec =
      url && isOpenableUrl(url)
        ? { class: "memo-md-link", attributes: { "data-link-url": url } }
        : { class: "memo-md-link" };
    decorations.push(Decoration.mark(spec).range(from, to));
  }

  /** カーソル時に見えるMarkdown記号を薄くし、本文と区別できるようにします。 */
  function markMarker(from: number, to: number) {
    mark(from, to, "memo-md-marker");
  }

  /**
   * 行頭記号（後続の空白込み）を固定幅の領域に収めます。
   * カーソル行で生記号が見えても、記号が領域より長い場合を除いて
   * 本文の開始位置が跳ねません。
   */
  function markMarkerSlot(from: number, to: number) {
    mark(from, to, "memo-md-marker memo-md-marker-slot");
  }

  /** 行頭インデントを表示上の入れ子段数に直します（タブは1段）。 */
  function indentLevel(indent: string): number {
    let width = 0;
    for (const char of indent) width += char === "\t" ? LIST_INDENT_SPACES : 1;
    return Math.round(width / LIST_INDENT_SPACES);
  }

  /**
   * リスト行・続き行に、入れ子段数に応じた左余白を付けます。
   * 余白は固定幅の記号領域の倍数で、行頭スペースの幅には頼りません。
   * リスト行は折り返し行も本文位置に揃うよう、CSS側で
   * 1行目だけ記号領域分を左へ寄せます（hanging indent）。
   */
  function decorateListLine(lineFrom: number, level: number, continuation: boolean) {
    decorations.push(
      Decoration.line({
        class: continuation ? "memo-md-continuation-line" : "memo-md-list-line",
        attributes: { style: `--memo-md-indent: ${level}` },
      }).range(lineFrom),
    );
  }

  const cursor = syntaxTree(state).cursor();
  do {
    const node = cursor.node;
    if (skippedNodes.has(node.name)) {
      // 子ノードへ降りずに次の兄弟へ進みます。
      if (!cursor.next(false)) break;
      continue;
    }

    const heading = /^ATXHeading([1-6])$/.exec(node.name);
    if (heading) {
      const level = Math.min(Number(heading[1]), 3);
      const line = doc.lineAt(node.from);
      decorations.push(
        Decoration.line({ class: `memo-md-heading memo-md-h${level}` }).range(line.from),
      );
      const marks = node.getChildren("HeaderMark");
      if (isActiveLine(node.from)) {
        for (const headerMark of marks) markMarker(headerMark.from, headerMark.to);
      } else {
        const first = marks[0];
        if (first) {
          let end = first.to;
          while (end < line.to && doc.sliceString(end, end + 1) === " ") end += 1;
          hide(first.from, end);
        }
        const last = marks[marks.length - 1];
        if (last && last !== first) {
          let start = last.from;
          while (start > line.from && doc.sliceString(start - 1, start) === " ") start -= 1;
          hide(start, last.to);
        }
      }
    } else if (node.name === "ListItem") {
      decorateListItem(node);
    } else if (node.name === "StrongEmphasis") {
      const marks = node.getChildren("EmphasisMark");
      // 対象は ** 形式だけです（__ は生テキストのままにします）。
      if (marks.length === 2 && doc.sliceString(marks[0].from, marks[0].to).startsWith("*")) {
        mark(marks[0].to, marks[1].from, "memo-md-strong");
        if (selectionIntersects(node.from, node.to)) {
          markMarker(marks[0].from, marks[0].to);
          markMarker(marks[1].from, marks[1].to);
        } else {
          hide(marks[0].from, marks[0].to);
          hide(marks[1].from, marks[1].to);
        }
      }
    } else if (node.name === "InlineCode") {
      const marks = node.getChildren("CodeMark");
      if (marks.length === 2) {
        mark(marks[0].to, marks[1].from, "memo-md-code");
        if (selectionIntersects(node.from, node.to)) {
          markMarker(marks[0].from, marks[0].to);
          markMarker(marks[1].from, marks[1].to);
        } else {
          hide(marks[0].from, marks[0].to);
          hide(marks[1].from, marks[1].to);
        }
      }
    } else if (node.name === "Link") {
      const marks = node.getChildren("LinkMark");
      if (marks.length >= 2) {
        const textFrom = marks[0].to;
        const textTo = marks[1].from;
        const urlNode = node.getChild("URL");
        markLink(textFrom, textTo, urlNode ? doc.sliceString(urlNode.from, urlNode.to) : null);
        if (selectionIntersects(node.from, node.to)) {
          markMarker(node.from, textFrom);
          markMarker(textTo, node.to);
        } else {
          hide(node.from, textFrom);
          hide(textTo, node.to);
        }
      }
    } else if (node.name === "URL" && node.parent?.name !== "Link") {
      // 裸URLです。文末の句読点などはリンクに含めません。
      let end = node.to;
      while (end > node.from && "。、！？）」』】,.!?;:".includes(doc.sliceString(end - 1, end))) {
        end -= 1;
      }
      markLink(node.from, end, doc.sliceString(node.from, end));
    }
  } while (cursor.next());

  decorateContinuationLines();

  return {
    decorations: Decoration.set(decorations, true),
    atomicRanges: Decoration.set(atomic, true),
  };

  /** 箇条書き・番号リスト・チェックボックスの行頭を装飾します。 */
  function decorateListItem(item: SyntaxNode) {
    const listMark = item.getChild("ListMark");
    if (!listMark) return;
    const markerText = doc.sliceString(listMark.from, listMark.to);
    const task = item.getChild("Task");
    const taskMarker = task?.getChild("TaskMarker");
    const line = doc.lineAt(listMark.from);
    const parsed = parseListLine(line.text);
    // 入力補助と同じ分解ができた行だけ、固定幅表示の対象にします。
    // 記号の後続空白までを固定幅領域に含め、行頭インデントは
    // 表示上隠して、入れ子段数に応じた左余白に置き換えます。
    const fixedWidth = parsed !== null && line.from + parsed.indent.length === listMark.from;
    const markerEnd = fixedWidth ? line.from + parsed.markerLength : listMark.to;
    if (fixedWidth) {
      decorateListLine(line.from, indentLevel(parsed.indent), false);
      hide(line.from, line.from + parsed.indent.length);
    }

    // - [] はlezerがTaskとして解釈しないため、入力補助の分解でも判定します。
    const isTask = (task && taskMarker) || parsed?.kind === "task";
    if (isTask) {
      const markerSlice = doc.sliceString(listMark.from, taskMarker?.to ?? markerEnd);
      const checked = /\[x\]/i.test(markerSlice);
      const emptyBracket = markerSlice.includes("[]");
      if (checked) {
        let textFrom = fixedWidth ? markerEnd : (taskMarker?.to ?? markerEnd);
        while (textFrom < line.to && doc.sliceString(textFrom, textFrom + 1) === " ") {
          textFrom += 1;
        }
        mark(textFrom, line.to, "memo-md-task-done");
      }
      if (isActiveLine(item.from)) {
        if (fixedWidth && parsed?.content === "") {
          // 空項目では生記号を部品にして、カーソルを本文位置に置きます。
          const widget = Decoration.replace({
            widget: new RawMarkerWidget(markerSlice.trimEnd()),
          });
          decorations.push(widget.range(listMark.from, markerEnd));
          atomic.push(widget.range(listMark.from, markerEnd));
        } else if (fixedWidth) markMarkerSlot(listMark.from, markerEnd);
        else markMarker(listMark.from, markerEnd);
      } else {
        const statePosition = emptyBracket
          ? listMark.from + markerSlice.indexOf("]")
          : (taskMarker?.from ?? listMark.from + 2) + 1;
        const widget = Decoration.replace({
          widget: new CheckboxWidget(checked, statePosition, emptyBracket),
        });
        decorations.push(widget.range(listMark.from, markerEnd));
        atomic.push(widget.range(listMark.from, markerEnd));
      }
      return;
    }

    if (item.parent?.name === "OrderedList") {
      if (fixedWidth && parsed?.content === "" && isActiveLine(item.from)) {
        const widget = Decoration.replace({
          widget: new RawMarkerWidget(doc.sliceString(listMark.from, markerEnd).trimEnd()),
        });
        decorations.push(widget.range(listMark.from, markerEnd));
        atomic.push(widget.range(listMark.from, markerEnd));
      } else if (fixedWidth)
        mark(listMark.from, markerEnd, "memo-md-list-mark memo-md-marker-slot");
      else mark(listMark.from, listMark.to, "memo-md-list-mark memo-md-marker");
    } else if (markerText === "-" && isActiveLine(item.from)) {
      // チェックボックスの入力途中（- [ や - [ ] など）では固定幅領域を
      // 使わず生テキストのままにします。領域に入れると記号の後ろに
      // 余白が入り、[ ] を続けて打てなくなるためです。
      const typingTask = parsed?.kind === "bullet" && /^\[(?:[ xX]\]?|\])?$/.test(parsed.content);
      if (fixedWidth && parsed?.content === "") {
        // 空項目では生記号を部品にして、カーソルを本文位置に置きます。
        const widget = Decoration.replace({ widget: new RawMarkerWidget("-") });
        decorations.push(widget.range(listMark.from, markerEnd));
        atomic.push(widget.range(listMark.from, markerEnd));
      } else if (fixedWidth && typingTask) {
        // 記号の位置だけは通常のリスト行に合わせ、幅は自然なままにします。
        mark(listMark.from, listMark.to, "memo-md-marker memo-md-marker-typing");
      } else if (fixedWidth) markMarkerSlot(listMark.from, markerEnd);
      else markMarker(listMark.from, listMark.to);
    } else if (markerText === "-") {
      const widget = Decoration.replace({ widget: new BulletWidget() });
      decorations.push(widget.range(listMark.from, markerEnd));
      atomic.push(widget.range(listMark.from, markerEnd));
    }
  }

  /**
   * Shift+Enterの続き行を装飾します。
   * 続き行は、直前のリスト項目（入れ子を挟む場合は親項目）の
   * 本文開始位置とインデントが一致する行として判定し、
   * 行頭スペースを隠して記号領域と同じ余白で本文位置に揃えます。
   * 空行を挟んだ行は続き行にしません。
   * 対象はShift+Enterが入れる半角スペースのインデントだけです。
   * タブも数えると、箇条書きの下でタブを2回打った行などが
   * 本文開始位置と文字数で一致して続き行と誤判定され、
   * タブが隠れてカーソルが進まないように見えます。
   */
  function decorateContinuationLines() {
    interface ListContext {
      indentLength: number;
      /** 本文開始位置（インデント＋記号幅）です。 */
      contentIndent: number;
      level: number;
    }
    const stack: ListContext[] = [];
    for (let number = 1; number <= doc.lines; number += 1) {
      const line = doc.line(number);
      if (line.text.trim() === "") {
        // Shift+Enter直後の空の続き行（スペースだけの行）も続き行として
        // 装飾します。空行として扱うと、入力を始めるまで行頭スペースが
        // そのまま表示されて本文位置がずれます。
        // 続き行スペースの後ろにTabを打った行も同じです。装飾を外すと
        // 左余白が消えた分とタブ幅が相殺し、カーソルがほとんど
        // 進まない（記号が長い項目では跳ねる）ように見えます。
        // 隠すのは続き行スペースだけで、タブはそのまま表示します。
        const indent = /^( +)[\t ]*$/.exec(line.text)?.[1] ?? "";
        const contextIndex =
          indent.length === 0
            ? -1
            : stack.map((context) => context.contentIndent).lastIndexOf(indent.length);
        if (contextIndex === -1) {
          stack.length = 0;
          continue;
        }
        const context = stack[contextIndex];
        stack.length = contextIndex + 1;
        decorateListLine(line.from, context.level, true);
        hide(line.from, line.from + indent.length);
        continue;
      }
      const parsed = parseListLine(line.text);
      if (parsed) {
        while (stack.length > 0 && stack[stack.length - 1].indentLength >= parsed.indent.length) {
          stack.pop();
        }
        stack.push({
          indentLength: parsed.indent.length,
          contentIndent: parsed.markerLength,
          level: indentLevel(parsed.indent),
        });
        continue;
      }
      const indent = /^ +/.exec(line.text)?.[0] ?? "";
      const contextIndex =
        indent.length === 0
          ? -1
          : stack.map((context) => context.contentIndent).lastIndexOf(indent.length);
      if (contextIndex === -1) {
        stack.length = 0;
        continue;
      }
      const context = stack[contextIndex];
      // 続き行より深い項目の文脈は終わったものとして捨てます。
      stack.length = contextIndex + 1;
      decorateListLine(line.from, context.level, true);
      hide(line.from, line.from + indent.length);
    }
  }
}

const markdownLivePreviewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    atomicRanges: DecorationSet;

    constructor(view: EditorView) {
      const built = buildMarkdownDecorations(view.state);
      this.decorations = built.decorations;
      this.atomicRanges = built.atomicRanges;
    }

    update(update: {
      docChanged: boolean;
      selectionSet: boolean;
      viewportChanged: boolean;
      state: EditorState;
      startState: EditorState;
    }) {
      // パースが進んだときも装飾を作り直します。
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        syntaxTree(update.state) !== syntaxTree(update.startState)
      ) {
        const built = buildMarkdownDecorations(update.state);
        this.decorations = built.decorations;
        this.atomicRanges = built.atomicRanges;
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/** ライブ表示の拡張一式です。.mdメモのときだけ有効にします。 */
export function markdownLivePreview(onHoverLink?: LinkHoverHandler): Extension {
  return [
    markdownLanguage,
    markdownInput(onHoverLink),
    markdownLivePreviewPlugin,
    EditorView.atomicRanges.of(
      (view) => view.plugin(markdownLivePreviewPlugin)?.atomicRanges ?? Decoration.none,
    ),
  ];
}
