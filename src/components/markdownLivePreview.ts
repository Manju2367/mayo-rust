import type { EditorState, Extension, Range } from "@codemirror/state";
import { Language, defineLanguageFacet, syntaxTree } from "@codemirror/language";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import { markdownInput } from "./markdownInput";
import type { LinkHoverHandler } from "./markdownLink";
import { analyzeListLines, isOpenableUrl, type AnalyzedListLine } from "./markdownShared";
import { collectMarkdownElements, markdownParser, type ListItemElement } from "./markdownElements";

/**
 * ライブ表示用のMarkdownパーサです。
 * コードブロック内の言語判定などは不要なため、lang-markdownのラッパーは使わず
 * lezerのパーサを直接使います（バンドル増分を抑えるため）。
 * GFMはチェックボックスと裸URLの自動リンク化のために有効にします。
 */
const markdownLanguage = new Language(defineLanguageFacet(), markdownParser, [], "markdown");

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

/**
 * チェックボックスです。クリックで本文の [ ] / [x] を切り替えます。
 *
 * eqに絶対位置を含めると、チェックボックスより上で1文字打つだけで
 * 以降の全チェックボックスのDOMが作り直されます。そのためeqは
 * チェック状態・挿入形式・記号内の相対位置だけを見て、クリック時は
 * DOMの現在位置（posAtDOM）から切り替える文字の位置を求めます。
 * 状態はDOM側にも持たせ、updateDOMでDOMを使い回した場合も
 * クリック処理が古い状態を読まないようにします。
 */
export class CheckboxWidget extends WidgetType {
  constructor(
    private readonly checked: boolean,
    /** 記号の開始位置から、チェック状態を表す1文字までの相対位置です。- [] の場合は ] の位置で、x を挿入します。 */
    private readonly stateOffset: number,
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
    checkbox.tabIndex = -1;
    slot.appendChild(checkbox);
    this.applyToDOM(slot, checkbox);
    checkbox.addEventListener("mousedown", (event) => {
      // カーソル移動で生テキスト表示に切り替わる前に、チェックだけを切り替えます。
      event.preventDefault();
      event.stopPropagation();
      const statePosition = view.posAtDOM(slot) + Number(slot.dataset.stateOffset ?? 0);
      view.dispatch({
        changes:
          slot.dataset.insertState === "true"
            ? { from: statePosition, insert: "x" }
            : {
                from: statePosition,
                to: statePosition + 1,
                insert: slot.dataset.checked === "true" ? " " : "x",
              },
      });
    });
    checkbox.addEventListener("click", (event) => {
      // mousedownで本文と表示を切り替え済みです。clickの標準動作まで
      // 通すと、使い回されたDOMのチェックがもう一度切り替わり、
      // 表示状態とテキストが1回分ずれてしまいます。
      event.preventDefault();
      event.stopPropagation();
    });
    return slot;
  }

  updateDOM(dom: HTMLElement): boolean {
    const checkbox = dom.querySelector<HTMLInputElement>("input.memo-md-checkbox");
    if (!checkbox) return false;
    this.applyToDOM(dom, checkbox);
    return true;
  }

  private applyToDOM(slot: HTMLElement, checkbox: HTMLInputElement) {
    checkbox.checked = this.checked;
    checkbox.setAttribute("aria-label", this.checked ? "完了済み" : "未完了");
    slot.dataset.checked = String(this.checked);
    slot.dataset.insertState = String(this.insertState);
    slot.dataset.stateOffset = String(this.stateOffset);
  }

  eq(other: WidgetType): boolean {
    return (
      other instanceof CheckboxWidget &&
      other.checked === this.checked &&
      other.stateOffset === this.stateOffset &&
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
  const analyzedLines = analyzeListLines(doc);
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

  // 要素の抽出（どの記号が隠れるか）は検索側と共通の markdownElements に任せ、
  // ここではカーソル状態に応じた装飾への変換だけを行います。
  for (const element of collectMarkdownElements(syntaxTree(state), doc)) {
    if (element.kind === "heading") {
      const level = Math.min(element.level, 3);
      decorations.push(
        Decoration.line({ class: `memo-md-heading memo-md-h${level}` }).range(element.lineFrom),
      );
      if (isActiveLine(element.from)) {
        for (const mark of element.marks) markMarker(mark.from, mark.to);
      } else {
        for (const range of element.markerRanges) hide(range.from, range.to);
      }
    } else if (element.kind === "listItem") {
      decorateListItem(element);
    } else if (element.kind === "strong" || element.kind === "code") {
      mark(
        element.contentFrom,
        element.contentTo,
        element.kind === "strong" ? "memo-md-strong" : "memo-md-code",
      );
      for (const range of element.markerRanges) {
        if (selectionIntersects(element.from, element.to)) markMarker(range.from, range.to);
        else hide(range.from, range.to);
      }
    } else if (element.kind === "link") {
      markLink(element.textFrom, element.textTo, element.url);
      for (const range of element.markerRanges) {
        if (selectionIntersects(element.from, element.to)) markMarker(range.from, range.to);
        else hide(range.from, range.to);
      }
    } else if (element.kind === "bareUrl") {
      markLink(element.from, element.to, element.url);
    }
  }

  decorateContinuationLines(analyzedLines);

  return {
    decorations: Decoration.set(decorations, true),
    atomicRanges: Decoration.set(atomic, true),
  };

  /** 箇条書き・番号リスト・チェックボックスの行頭を装飾します。 */
  function decorateListItem(item: ListItemElement) {
    const { parsed, markerEnd } = item;
    const listMark = { from: item.listMarkFrom, to: item.listMarkTo };
    const line = { from: item.lineFrom, to: item.lineTo };
    // 要素は対象記法として成立した項目だけです。同行入れ子の内側などは
    // 要素にならないため、生テキストのまま表示されます。
    // 記号の後続空白までを固定幅領域に含め、行頭インデントは
    // 表示上隠して、入れ子段数に応じた左余白に置き換えます。
    // 表示段数はインデント幅ではなく、構造上の祖先項目の数で決めます。
    decorateListLine(line.from, analyzedLines[doc.lineAt(line.from).number - 1]?.level ?? 0, false);
    hide(line.from, line.from + parsed.indent.length);

    if (item.isTask) {
      const { markerSlice, checked, emptyBracket } = item;
      if (checked) {
        let textFrom = markerEnd;
        while (textFrom < line.to && doc.sliceString(textFrom, textFrom + 1) === " ") {
          textFrom += 1;
        }
        mark(textFrom, line.to, "memo-md-task-done");
      }
      if (isActiveLine(item.from)) {
        if (parsed.content === "") {
          // 空項目では生記号を部品にして、カーソルを本文位置に置きます。
          const widget = Decoration.replace({
            widget: new RawMarkerWidget(markerSlice.trimEnd()),
          });
          decorations.push(widget.range(listMark.from, markerEnd));
          atomic.push(widget.range(listMark.from, markerEnd));
        } else markMarkerSlot(listMark.from, markerEnd);
      } else {
        const widget = Decoration.replace({
          widget: new CheckboxWidget(checked, item.statePosition - listMark.from, emptyBracket),
        });
        decorations.push(widget.range(listMark.from, markerEnd));
        atomic.push(widget.range(listMark.from, markerEnd));
      }
      return;
    }

    if (item.ordered) {
      if (parsed.content === "" && isActiveLine(item.from)) {
        const widget = Decoration.replace({
          widget: new RawMarkerWidget(doc.sliceString(listMark.from, markerEnd).trimEnd()),
        });
        decorations.push(widget.range(listMark.from, markerEnd));
        atomic.push(widget.range(listMark.from, markerEnd));
      } else mark(listMark.from, markerEnd, "memo-md-list-mark memo-md-marker-slot");
    } else if (isActiveLine(item.from)) {
      // チェックボックスの入力途中（- [ や - [ ] など）では固定幅領域を
      // 使わず生テキストのままにします。領域に入れると記号の後ろに
      // 余白が入り、[ ] を続けて打てなくなるためです。
      const typingTask = /^\[(?:[ xX]\]?|\])?$/.test(parsed.content);
      if (parsed.content === "") {
        // 空項目では生記号を部品にして、カーソルを本文位置に置きます。
        const widget = Decoration.replace({ widget: new RawMarkerWidget("-") });
        decorations.push(widget.range(listMark.from, markerEnd));
        atomic.push(widget.range(listMark.from, markerEnd));
      } else if (typingTask) {
        // 記号の位置だけは通常のリスト行に合わせ、幅は自然なままにします。
        mark(listMark.from, listMark.to, "memo-md-marker memo-md-marker-typing");
      } else markMarkerSlot(listMark.from, markerEnd);
    } else {
      const widget = Decoration.replace({ widget: new BulletWidget() });
      decorations.push(widget.range(listMark.from, markerEnd));
      atomic.push(widget.range(listMark.from, markerEnd));
    }
  }

  /**
   * Shift+Enterの続き行を装飾します。
   * 続き行かどうかは入力補助と共通の判定（analyzeListLines）で決め、
   * 行頭スペースを隠して記号領域と同じ余白で本文位置に揃えます。
   * 空の続き行や、続き行スペースの後ろにタブがある行も同じ判定で
   * 続き行になり、隠れるのは続き行スペースだけです。
   */
  function decorateContinuationLines(analyzed: AnalyzedListLine[]) {
    for (const { lineNumber, continuation } of analyzed) {
      if (!continuation) continue;
      const line = doc.line(lineNumber);
      decorateListLine(line.from, continuation.level, true);
      hide(line.from, line.from + continuation.indentLength);
    }
  }
}

/**
 * 選択範囲のうち、装飾の見え方に影響する部分だけを表す署名です。
 * 行頭記号はカーソル行、太字・コード・リンクの記号は要素内に
 * カーソルがあるかどうかで出し入れが決まるため、その2つが
 * 変わらなければ装飾を作り直す必要はありません。
 */
export function markdownSelectionSignature(state: EditorState): string {
  const doc = state.doc;
  const activeLines = new Set<number>();
  for (const range of state.selection.ranges) {
    const firstLine = doc.lineAt(range.from).number;
    const lastLine = doc.lineAt(range.to).number;
    for (let line = firstLine; line <= lastLine; line += 1) activeLines.add(line);
  }
  const activeElements: number[] = [];
  const elements = collectMarkdownElements(syntaxTree(state), doc);
  elements.forEach((element, index) => {
    if (element.kind !== "strong" && element.kind !== "code" && element.kind !== "link") return;
    if (
      state.selection.ranges.some((range) => range.from <= element.to && range.to >= element.from)
    ) {
      activeElements.push(index);
    }
  });
  return `${[...activeLines].sort((a, b) => a - b).join(",")}|${activeElements.join(",")}`;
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
      state: EditorState;
      startState: EditorState;
    }) {
      // パースが進んだときも装飾を作り直します。カーソル移動だけの
      // ときは、記号の出し入れが変わる場合に限って作り直します。
      if (
        update.docChanged ||
        syntaxTree(update.state) !== syntaxTree(update.startState) ||
        (update.selectionSet &&
          markdownSelectionSignature(update.state) !==
            markdownSelectionSignature(update.startState))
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
