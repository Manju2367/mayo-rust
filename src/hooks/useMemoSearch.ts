import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { findMatches } from "../search";
import type { MemoEditorHandle } from "../components/MemoEditor";

interface MemoSearchRefs {
  editor: RefObject<MemoEditorHandle | null>;
}

/**
 * メモ本文の検索・置換まわり（状態、ハイライト位置合わせ、
 * フォーカス移動、置換操作）をまとめたフックです。
 * エディタ側のrefは呼び出し側から渡してもらいます。
 */
export function useMemoSearch(memo: string, { editor }: MemoSearchRefs) {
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

  // 一致箇所のハイライトをエディタへ反映します。閉じたら消します。
  useEffect(() => {
    if (isSearchOpen && matches.length > 0) {
      editor.current?.setSearchHighlights(matches, selectedMatchIndex);
    } else {
      editor.current?.clearSearchHighlights();
    }
  }, [isSearchOpen, matches, selectedMatchIndex, editor]);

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
    requestAnimationFrame(() => editor.current?.focus());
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

  /** エディタの範囲を置き換えます（undo履歴に乗ります）。 */
  function insertMemoText(start: number, end: number, text: string) {
    return editor.current?.replaceRange(start, end, text) ?? false;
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
      editor.current?.undo();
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
