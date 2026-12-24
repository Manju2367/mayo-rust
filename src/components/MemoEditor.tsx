import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { Compartment, EditorState, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, drawSelection, keymap, placeholder } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, undo } from "@codemirror/commands";
import type { SearchMatch } from "../search";

/** 親コンポーネントやフックからエディタを操作するための窓口です。 */
export interface MemoEditorHandle {
  focus: () => void;
  getValue: () => string;
  /** 範囲を置き換えます。undo履歴に乗ります。 */
  replaceRange: (start: number, end: number, text: string) => boolean;
  undo: () => boolean;
  /** 検索一致のハイライトを付け直し、選択中の一致が見える位置へスクロールします。 */
  setSearchHighlights: (matches: SearchMatch[], activeIndex: number) => void;
  clearSearchHighlights: () => void;
  /** 文字倍率の変更など、表示寸法が変わったときに再計測させます。 */
  refresh: () => void;
}

interface MemoEditorProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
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
 * メモ本文のエディタです。CodeMirror 6でプレーンテキストを編集します。
 * 本文の正は親が持つ文字列で、外部から値が変わったら（メモの切り替えなど）
 * undo履歴ごと作り直して、前のメモの内容へundoで戻れないようにします。
 */
const MemoEditor = forwardRef<MemoEditorHandle, MemoEditorProps>(function MemoEditor(
  { value, onChange, placeholder: placeholderText },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const placeholderCompartmentRef = useRef(new Compartment());
  const placeholderRef = useRef(placeholderText);
  placeholderRef.current = placeholderText;

  function createExtensions() {
    return [
      history(),
      drawSelection(),
      EditorView.lineWrapping,
      keymap.of([
        { key: "Tab", run: insertTab },
        { key: "Shift-Tab", run: insertTab },
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      placeholderCompartmentRef.current.of(placeholder(placeholderRef.current)),
      searchHighlightField,
      EditorView.contentAttributes.of({
        "aria-label": "メモの内容",
        spellcheck: "false",
        autocorrect: "off",
        autocapitalize: "off",
      }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) onChangeRef.current(update.state.doc.toString());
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
    if (!view || view.state.doc.toString() === value) return;
    view.setState(EditorState.create({ doc: value, extensions: createExtensions() }));
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: placeholderCompartmentRef.current.reconfigure(placeholder(placeholderText)),
    });
  }, [placeholderText]);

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
    undo: () => {
      const view = viewRef.current;
      return view ? undo(view) : false;
    },
    setSearchHighlights: (matches, activeIndex) => {
      const view = viewRef.current;
      if (!view) return;
      const active = matches[activeIndex];
      view.dispatch({
        effects: [
          setSearchHighlightEffect.of({ matches, activeIndex }),
          ...(active ? [EditorView.scrollIntoView(active.start, { y: "nearest" })] : []),
        ],
      });
    },
    clearSearchHighlights: () => {
      viewRef.current?.dispatch({
        effects: setSearchHighlightEffect.of({ matches: [], activeIndex: 0 }),
      });
    },
    refresh: () => viewRef.current?.requestMeasure(),
  }));

  return <div ref={hostRef} className="memo-editor" />;
});

export default MemoEditor;
