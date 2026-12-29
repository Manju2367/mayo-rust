import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from "react";
import { Compartment, EditorState, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, drawSelection, keymap, placeholder } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, redo, undo } from "@codemirror/commands";
import type { SearchMatch } from "../search";
import { markdownLivePreview } from "./markdownLivePreview";

/** 親コンポーネントやフックからエディタを操作するための窓口です。 */
export interface MemoEditorHandle {
  focus: () => void;
  getValue: () => string;
  /** 範囲を置き換えます。undo履歴に乗ります。 */
  replaceRange: (start: number, end: number, text: string) => boolean;
  /**
   * 複数の範囲を1回の変更で置き換えます（すべて置換用）。
   * 全文置換と違い、触れていない行は変更として扱われず、
   * カーソル位置もCodeMirrorのマッピングで保持されます。
   * undoは1回でまとめて戻ります。
   */
  replaceRanges: (ranges: { start: number; end: number; text: string }[]) => boolean;
  undo: () => boolean;
  /** 文字倍率の変更など、表示寸法が変わったときに再計測させます。 */
  refresh: () => void;
}

interface MemoEditorProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  /** 検索一致のハイライト。表示しないときは空配列を渡します。 */
  searchMatches: SearchMatch[];
  activeSearchMatchIndex: number;
  /** .mdメモのときだけtrueにし、Markdownをライブ表示します。 */
  markdown: boolean;
  /** リンクにホバーしたとき、そのURL（外れたらnull）を通知します。 */
  onHoverLinkUrl?: (url: string | null) => void;
}

interface SearchHighlightState {
  matches: SearchMatch[];
  activeIndex: number;
}

const setSearchHighlightEffect = StateEffect.define<SearchHighlightState>();

const searchHighlightField = StateField.define({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let next = decorations.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setSearchHighlightEffect)) continue;
      const { matches, activeIndex } = effect.value;
      next = Decoration.set(
        matches.map((match, index) =>
          Decoration.mark({
            class:
              index === activeIndex
                ? "memo-search-highlight memo-search-highlight-active"
                : "memo-search-highlight",
          }).range(match.start, match.end),
        ),
      );
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * 選択範囲の色を、従来のtextareaの::selectionと同じ配色にします。
 * drawSelectionの選択レイヤーはCodeMirror既定テーマの色が優先されるため、
 * CSSファイルではなくEditorView.themeで上書きします。
 */
const selectionTheme = EditorView.theme({
  "& .cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground":
    {
      backgroundColor: "var(--color-accent-muted)",
    },
  ".cm-content": {
    color: "var(--color-text-primary)",
  },
});

/** Tabキーでタブ文字を挿入します（従来のtextareaと同じ挙動です）。 */
function insertTab(view: EditorView): boolean {
  const { from, to } = view.state.selection.main;
  view.dispatch({
    changes: { from, to, insert: "\t" },
    selection: { anchor: from + 1 },
    scrollIntoView: true,
  });
  return true;
}

/**
 * Shift+Tabで選択行の行頭インデントを1段（タブ文字1つ、または
 * 半角スペース最大4つ）戻します。Markdownのリスト文脈では
 * markdownInput側の処理が先に働くため、ここに来るのは通常行と
 * .txtの行だけです。インデントがなければ何もしません。
 * 以前はShift+Tabでもタブ文字が挿入されていました。
 */
function outdentLines(view: EditorView): boolean {
  const { state } = view;
  const changes: { from: number; to: number }[] = [];
  const seenLineNumbers = new Set<number>();
  for (const range of state.selection.ranges) {
    const firstLine = state.doc.lineAt(range.from).number;
    // 選択末尾が行頭ちょうどのとき、その行は選択に含まれていないものとして扱います。
    const lastLine = state.doc.lineAt(Math.max(range.from, range.to - 1)).number;
    for (let lineNumber = firstLine; lineNumber <= lastLine; lineNumber += 1) {
      if (seenLineNumbers.has(lineNumber)) continue;
      seenLineNumbers.add(lineNumber);
      const line = state.doc.line(lineNumber);
      const indent = /^(?:\t| {1,4})/.exec(line.text);
      if (indent) changes.push({ from: line.from, to: line.from + indent[0].length });
    }
  }
  if (changes.length > 0) {
    view.dispatch({ changes, scrollIntoView: true });
  }
  return true;
}

/**
 * メモ本文のエディタです。CodeMirror 6で編集し、.mdメモではMarkdownをライブ表示します。
 * 本文の正は親が持つ文字列で、外部から値が変わったら（メモの切り替えなど）
 * undo履歴ごと作り直して、前のメモの内容へundoで戻れないようにします。
 */
const MemoEditor = forwardRef<MemoEditorHandle, MemoEditorProps>(function MemoEditor(
  {
    value,
    onChange,
    placeholder: placeholderText,
    searchMatches,
    activeSearchMatchIndex,
    markdown,
    onHoverLinkUrl,
  },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  // 自分が最後に親へ通知した値です。親から同じ値が戻ってきたときは
  // 本文全体を文字列化して比較する処理を省略できます。
  const lastNotifiedValueRef = useRef(value);
  // 直前に当てた検索ハイライトが空だったかどうかです。
  // 一致なしが続く間は打鍵ごとにdispatchしないために使います。
  const lastHighlightWasEmptyRef = useRef(false);
  // 前回スクロールしたときのアクティブ一致です。編集中に一致の位置が
  // ずれても、アクティブが変わっていなければ表示を引き戻しません。
  const lastScrolledActiveRef = useRef<{ index: number; hadMatches: boolean }>({
    index: -1,
    hadMatches: false,
  });
  const placeholderCompartmentRef = useRef(new Compartment());
  const placeholderRef = useRef(placeholderText);
  placeholderRef.current = placeholderText;
  const markdownCompartmentRef = useRef(new Compartment());
  const markdownRef = useRef(markdown);
  markdownRef.current = markdown;
  const onHoverLinkUrlRef = useRef(onHoverLinkUrl);
  onHoverLinkUrlRef.current = onHoverLinkUrl;
  const notifyHoverLinkUrl = useCallback((url: string | null) => {
    onHoverLinkUrlRef.current?.(url);
  }, []);

  function createExtensions() {
    return [
      history(),
      drawSelection(),
      selectionTheme,
      EditorView.lineWrapping,
      keymap.of([
        { key: "Tab", run: insertTab },
        { key: "Shift-Tab", run: outdentLines },
        // historyKeymapのredoはWindowsではCtrl+Yのみのため、Ctrl+Shift+Zも足します。
        { key: "Mod-Shift-z", run: redo, preventDefault: true },
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      placeholderCompartmentRef.current.of(placeholder(placeholderRef.current)),
      // 検索ハイライトをMarkdown装飾より前に置き、コードやリンクの
      // 装飾が外側になるようにします。逆だと一致箇所で装飾が分割され、
      // インラインコードの余白が断片ごとに付いて切り離されて見えます。
      searchHighlightField,
      markdownCompartmentRef.current.of(
        markdownRef.current ? markdownLivePreview(notifyHoverLinkUrl) : [],
      ),
      EditorView.contentAttributes.of({
        "aria-label": "メモの内容",
        spellcheck: "false",
        autocorrect: "off",
        autocapitalize: "off",
      }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          const nextValue = update.state.doc.toString();
          lastNotifiedValueRef.current = nextValue;
          onChangeRef.current(nextValue);
        }
      }),
    ];
  }

  // CodeMirrorの生成は初回だけ行い、以降の値の同期は下のeffectで扱います。
  useEffect(() => {
    if (!hostRef.current) return;
    const view = new EditorView({
      state: EditorState.create({ doc: value, extensions: createExtensions() }),
      parent: hostRef.current,
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 外部からの値変更（メモを開く・新規・削除）は履歴ごと差し替えます。
  useEffect(() => {
    const view = viewRef.current;
    if (!view || value === lastNotifiedValueRef.current) return;
    if (view.state.doc.toString() === value) {
      lastNotifiedValueRef.current = value;
      return;
    }
    lastNotifiedValueRef.current = value;
    view.setState(EditorState.create({ doc: value, extensions: createExtensions() }));
  }, [value]);

  // 検索ハイライトは値の同期より後に当てます。メモを開いた直後は
  // エディタの生成・値の差し替えと重なるため、外側から命令的に当てると
  // 差し替えで消えたままになることがあります。
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    // 一致なしが続く間は、空の装飾セットを当て直すだけのdispatchを省きます。
    // メモ切替で状態が作り直されても装飾は空のままなので、取りこぼしはありません。
    // 一致ありからなしへ変わったときは、消すために一度だけdispatchします。
    if (searchMatches.length === 0 && lastHighlightWasEmptyRef.current) return;
    lastHighlightWasEmptyRef.current = searchMatches.length === 0;
    view.dispatch({
      effects: setSearchHighlightEffect.of({
        matches: searchMatches,
        activeIndex: activeSearchMatchIndex,
      }),
    });
  }, [value, searchMatches, activeSearchMatchIndex]);

  // アクティブ一致へのスクロールは、アクティブが変わったときと
  // 一致が現れたとき（検索を開いた直後・引き継ぎ）だけ行います。
  // 検索を開いたまま別の場所を編集しても、表示は引き戻されません。
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const active = searchMatches[activeSearchMatchIndex];
    const last = lastScrolledActiveRef.current;
    const shouldScroll =
      active !== undefined && (last.index !== activeSearchMatchIndex || !last.hadMatches);
    lastScrolledActiveRef.current = {
      index: activeSearchMatchIndex,
      hadMatches: searchMatches.length > 0,
    };
    if (shouldScroll) {
      view.dispatch({
        effects: EditorView.scrollIntoView(active.start, { y: "nearest" }),
      });
    }
  }, [searchMatches, activeSearchMatchIndex]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: placeholderCompartmentRef.current.reconfigure(placeholder(placeholderText)),
    });
  }, [placeholderText]);

  // ライブ表示と生テキスト表示の切り替えは、本文や履歴に触れず表示だけ変えます。
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: markdownCompartmentRef.current.reconfigure(
        markdown ? markdownLivePreview(notifyHoverLinkUrl) : [],
      ),
    });
  }, [markdown, notifyHoverLinkUrl]);

  useImperativeHandle(ref, () => ({
    focus: () => viewRef.current?.focus(),
    getValue: () => viewRef.current?.state.doc.toString() ?? "",
    replaceRange: (start, end, text) => {
      const view = viewRef.current;
      if (!view) return false;
      view.dispatch({
        changes: { from: start, to: end, insert: text },
        selection: { anchor: start + text.length },
      });
      return true;
    },
    replaceRanges: (ranges) => {
      const view = viewRef.current;
      if (!view || ranges.length === 0) return false;
      view.dispatch({
        changes: ranges.map((range) => ({
          from: range.start,
          to: range.end,
          insert: range.text,
        })),
      });
      return true;
    },
    undo: () => {
      const view = viewRef.current;
      return view ? undo(view) : false;
    },
    refresh: () => viewRef.current?.requestMeasure(),
  }));

  return <div ref={hostRef} className="memo-editor" />;
});

export default MemoEditor;
