import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { findMatches } from "../search";

interface MemoSearchRefs {
  memoInput: RefObject<HTMLTextAreaElement | null>;
  memoEditor: RefObject<HTMLElement | null>;
  highlightLayer: RefObject<HTMLElement | null>;
  /** 倍率が変わったらハイライト層の文字組みを合わせ直すために使います。 */
  fontScale: number;
}

/**
 * メモ本文の検索・置換まわり（状態、ハイライト位置合わせ、
 * フォーカス移動、置換操作）をまとめたフックです。
 * エディタ側のrefは呼び出し側から渡してもらいます。
 */
export function useMemoSearch(
  memo: string,
  { memoInput, memoEditor, highlightLayer, fontScale }: MemoSearchRefs,
) {
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isReplaceOpen, setIsReplaceOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const searchInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const previousMatchButton = useRef<HTMLButtonElement>(null);
  const nextMatchButton = useRef<HTMLButtonElement>(null);
  const replaceButton = useRef<HTMLButtonElement>(null);
  const replaceAllButton = useRef<HTMLButtonElement>(null);
  const closeSearchButton = useRef<HTMLButtonElement>(null);
  const toggleReplaceButton = useRef<HTMLButtonElement>(null);
  const isSearchOpenRef = useRef(isSearchOpen);
  // 一覧検索からの引き継ぎでは、検索語を全選択せずに開きます。
  const selectOnOpenRef = useRef(true);
  const isReplaceOpenRef = useRef(isReplaceOpen);

  const matches = useMemo(() => findMatches(memo, searchQuery), [memo, searchQuery]);
  const selectedMatchIndex = matches.length === 0 ? 0 : activeMatchIndex % matches.length;
  isSearchOpenRef.current = isSearchOpen;
  isReplaceOpenRef.current = isReplaceOpen;

  // ハイライト層をエディタの表示位置・文字組みに合わせ、選択中の一致が見えるようスクロールします。
  useLayoutEffect(() => {
    const input = memoInput.current;
    const layer = highlightLayer.current;
    const editor = memoEditor.current;
    if (!isSearchOpen || matches.length === 0 || !input || !layer || !editor) return;

    function syncLayer() {
      if (!input || !layer || !editor) return;
      const inputBounds = input.getBoundingClientRect();
      const editorBounds = editor.getBoundingClientRect();
      const computed = window.getComputedStyle(input);

      layer.style.left = `${inputBounds.left - editorBounds.left}px`;
      layer.style.top = `${inputBounds.top - editorBounds.top}px`;
      layer.style.width = `${input.clientWidth}px`;
      layer.style.height = `${input.clientHeight}px`;
      layer.style.font = computed.font;
      layer.style.lineHeight = computed.lineHeight;
      layer.style.letterSpacing = computed.letterSpacing;
      layer.style.wordSpacing = computed.wordSpacing;
      layer.style.textAlign = computed.textAlign;
      layer.style.textIndent = computed.textIndent;
      layer.style.textTransform = computed.textTransform;
      layer.style.direction = computed.direction;
      layer.style.padding = computed.padding;
      layer.style.tabSize = computed.tabSize;
      layer.style.whiteSpace = computed.whiteSpace;
      layer.style.overflowWrap = computed.overflowWrap;
      layer.style.wordBreak = computed.wordBreak;
      layer.scrollTop = input.scrollTop;
      layer.scrollLeft = input.scrollLeft;

      const activeMark = layer.querySelector<HTMLElement>('[data-active="true"]');
      if (activeMark) {
        const markBounds = activeMark.getBoundingClientRect();
        const visibleTop = inputBounds.top + input.clientTop;
        const visibleBottom = visibleTop + input.clientHeight;
        if (markBounds.top < visibleTop) {
          input.scrollTop -= visibleTop - markBounds.top;
        } else if (markBounds.bottom > visibleBottom) {
          input.scrollTop += markBounds.bottom - visibleBottom;
        }
        layer.scrollTop = input.scrollTop;
      }
    }

    syncLayer();
    const observer = new ResizeObserver(syncLayer);
    observer.observe(input);
    observer.observe(editor);
    window.addEventListener("resize", syncLayer);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", syncLayer);
    };
  }, [
    isSearchOpen,
    matches,
    memo,
    selectedMatchIndex,
    memoInput,
    memoEditor,
    highlightLayer,
    fontScale,
  ]);

  useEffect(() => {
    if (!isSearchOpen) return;
    requestAnimationFrame(() => {
      searchInput.current?.focus();
      if (selectOnOpenRef.current) searchInput.current?.select();
      selectOnOpenRef.current = true;
    });
  }, [isSearchOpen]);

  /** 検索バーを開いて検索欄へフォーカスします。 */
  function openSearch() {
    setIsSearchOpen(true);
    requestAnimationFrame(() => {
      searchInput.current?.focus();
      searchInput.current?.select();
    });
  }

  /**
   * 一覧検索の語を引き継いで検索バーを開きます。
   * 本文に一致する最初の語だけを使い、なければ開きません。
   * フォーカスは検索欄に当てますが、全選択はしません。
   */
  function openSearchWithQuery(query: string, content: string) {
    const terms = query.split(/\s+/u).filter((term) => term !== "");
    const term = terms.find((candidate) => findMatches(content, candidate).length > 0);
    if (!term) return;
    selectOnOpenRef.current = false;
    setSearchQuery(term);
    setActiveMatchIndex(0);
    setIsSearchOpen(true);
    requestAnimationFrame(() => {
      const input = searchInput.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }

  /** Closes the search controls and restores focus to the memo editor. */
  function closeSearch() {
    setIsSearchOpen(false);
    setIsReplaceOpen(false);
    requestAnimationFrame(() => memoInput.current?.focus());
  }

  /** フォーカスを動かさずに検索バーを閉じます（一覧画面へ移るとき用）。 */
  function hideSearch() {
    setIsSearchOpen(false);
    setIsReplaceOpen(false);
  }

  /** 検索文字列を変更し、選択中の一致を先頭へ戻します。 */
  function changeSearchQuery(value: string) {
    setSearchQuery(value);
    setActiveMatchIndex(0);
  }

  /** 置換欄の開閉を切り替え、フォーカスを移します。 */
  function toggleReplace() {
    if (isReplaceOpen) {
      setIsReplaceOpen(false);
      requestAnimationFrame(() => toggleReplaceButton.current?.focus());
    } else {
      setIsReplaceOpen(true);
      requestAnimationFrame(() => replaceInput.current?.focus());
    }
  }

  /** Moves the active match by one result, wrapping at either end. */
  function moveSearchMatch(direction: -1 | 1) {
    if (matches.length === 0) return;
    setActiveMatchIndex((index) => (index + direction + matches.length) % matches.length);
  }

  /** Replaces the selected editor text through the browser edit history. */
  function insertMemoText(start: number, end: number, text: string) {
    const input = memoInput.current;
    if (!input) return false;
    const previousFocus = document.activeElement;
    input.focus();
    input.setSelectionRange(start, end);
    // 空文字への置換は選択範囲の削除として実行します（undo履歴に乗ります）。
    const inserted =
      text === ""
        ? document.execCommand("delete")
        : document.execCommand("insertText", false, text);
    if (previousFocus instanceof HTMLElement) previousFocus.focus();
    return inserted;
  }

  /** 選択中の一致を置換後の文字列へ置き換えます（空文字なら削除）。 */
  function replaceCurrentMatch() {
    const match = matches[selectedMatchIndex];
    if (!match) return;
    if (!insertMemoText(match.start, match.end, replaceText)) return;
    const nextMemo = `${memo.slice(0, match.start)}${replaceText}${memo.slice(match.end)}`;
    const nextMatches = findMatches(nextMemo, searchQuery);
    const nextMatch = matches[selectedMatchIndex + 1];
    const nextMatchStart = nextMatch
      ? nextMatch.start + replaceText.length - (match.end - match.start)
      : matches[0]?.start;
    const nextIndex = nextMatches.findIndex((next) => next.start === nextMatchStart);
    setActiveMatchIndex(nextIndex === -1 ? 0 : nextIndex);
  }

  /** すべての一致を置換後の文字列へ置き換えます（空文字なら削除）。 */
  function replaceAllMatches() {
    if (matches.length === 0) return;
    const escapedQuery = searchQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const nextMemo = memo.replace(new RegExp(escapedQuery, "giu"), () => replaceText);
    if (!insertMemoText(0, memo.length, nextMemo)) return;
    setActiveMatchIndex(0);
  }

  /**
   * 検索バー表示中のキー操作（置換ボタン上でのCtrl+Z、Tabでのフォーカス循環）を処理します。
   * 処理したら true を返します。
   */
  function handleSearchKeyDown(event: KeyboardEvent): boolean {
    const key = event.key.toLowerCase();
    const hasModifier = event.ctrlKey || event.metaKey;
    if (
      hasModifier &&
      !event.altKey &&
      !event.shiftKey &&
      key === "z" &&
      (document.activeElement === replaceButton.current ||
        document.activeElement === replaceAllButton.current)
    ) {
      event.preventDefault();
      const undoFocusTarget = document.activeElement;
      memoInput.current?.focus();
      document.execCommand("undo");
      if (undoFocusTarget instanceof HTMLElement) undoFocusTarget.focus();
      return true;
    }
    if (isSearchOpenRef.current && event.key === "Tab") {
      const focusable = [
        searchInput.current,
        ...(isReplaceOpenRef.current
          ? [replaceInput.current, replaceButton.current, replaceAllButton.current]
          : []),
        previousMatchButton.current,
        nextMatchButton.current,
        closeSearchButton.current,
        toggleReplaceButton.current,
      ].filter((element): element is HTMLButtonElement | HTMLInputElement => element !== null);
      if (focusable.length === 0) return false;
      event.preventDefault();
      const currentIndex = focusable.findIndex((element) => element === document.activeElement);
      const nextIndex =
        currentIndex === -1
          ? event.shiftKey
            ? focusable.length - 1
            : 0
          : (currentIndex + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length;
      focusable[nextIndex]?.focus();
      return true;
    }
    return false;
  }

  return {
    isSearchOpen,
    isReplaceOpen,
    searchQuery,
    replaceText,
    matches,
    selectedMatchIndex,
    openSearch,
    openSearchWithQuery,
    closeSearch,
    hideSearch,
    changeSearchQuery,
    setReplaceText,
    toggleReplace,
    moveSearchMatch,
    replaceCurrentMatch,
    replaceAllMatches,
    handleSearchKeyDown,
    refs: {
      searchInput,
      replaceInput,
      previousMatchButton,
      nextMatchButton,
      replaceButton,
      replaceAllButton,
      closeSearchButton,
      toggleReplaceButton,
    },
  };
}

export type MemoSearch = ReturnType<typeof useMemoSearch>;
