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
import { isOpenableUrl, markdownInput, type LinkHoverHandler } from "./markdownInput";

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

/** 箇条書きの「-」の代わりに表示する記号です。 */
class BulletWidget extends WidgetType {
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "memo-md-bullet";
    span.textContent = "•";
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
    /** チェック状態を表す1文字（空白か x）の位置です。 */
    private readonly statePosition: number,
  ) {
    super();
  }

  toDOM(view: EditorView): HTMLElement {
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
        changes: {
          from: this.statePosition,
          to: this.statePosition + 1,
          insert: this.checked ? " " : "x",
        },
      });
    });
    return checkbox;
  }

  eq(other: WidgetType): boolean {
    return (
      other instanceof CheckboxWidget &&
      other.checked === this.checked &&
      other.statePosition === this.statePosition
    );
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

    if (task && taskMarker) {
      const checked = /\[x\]/i.test(doc.sliceString(taskMarker.from, taskMarker.to));
      if (checked) {
        const line = doc.lineAt(taskMarker.to);
        let textFrom = taskMarker.to;
        while (textFrom < line.to && doc.sliceString(textFrom, textFrom + 1) === " ") {
          textFrom += 1;
        }
        mark(textFrom, line.to, "memo-md-task-done");
      }
      if (isActiveLine(item.from)) {
        markMarker(listMark.from, taskMarker.to);
      } else {
        const widget = Decoration.replace({
          widget: new CheckboxWidget(checked, taskMarker.from + 1),
        });
        decorations.push(widget.range(listMark.from, taskMarker.to));
        atomic.push(widget.range(listMark.from, taskMarker.to));
      }
      return;
    }

    if (item.parent?.name === "OrderedList") {
      mark(listMark.from, listMark.to, "memo-md-list-mark memo-md-marker");
    } else if (markerText === "-" && isActiveLine(item.from)) {
      markMarker(listMark.from, listMark.to);
    } else if (markerText === "-") {
      const widget = Decoration.replace({ widget: new BulletWidget() });
      decorations.push(widget.range(listMark.from, listMark.to));
      atomic.push(widget.range(listMark.from, listMark.to));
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
