import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { EMPTY_MATCHES, findMatches, splitSearchTerms } from "../search";
import { nextWrappedIndex } from "../wrappedIndex";
import type { MemoEditorHandle } from "../components/MemoEditor";

interface MemoSearchRefs {
  editor: RefObject<MemoEditorHandle | null>;
}

/**
 * メモ本文の検索・置換まわり（状態、ハイライト位置合わせ、
 * フォーカス移動、置換操作）をまとめたフックです。
 * エディタ側のrefは呼び出し側から渡してもらいます。
 */
export function useMemoSearch(memo: string, isMarkdown: boolean, { editor }: MemoSearchRefs) {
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

  // 検索を閉じている間は一致を計算しません。検索語が残っていても
  // 打鍵ごとに本文全体の検索（.mdではMarkdownパースまで）を走らせないためです。
  const matches = useMemo(
    () => (isSearchOpen ? findMatches(memo, searchQuery, isMarkdown) : EMPTY_MATCHES),
    [isSearchOpen, memo, searchQuery, isMarkdown],
  );
  const selectedMatchIndex = matches.length === 0 ? 0 : activeMatchIndex % matches.length;
  isSearchOpenRef.current = isSearchOpen;
  isReplaceOpenRef.current = isReplaceOpen;

  /**
   * 描画後に検索欄へフォーカスし、続けて afterFocus で選択範囲を整えます。
   * 検索バーを開く3経路（開いた直後のeffect・Ctrl+F・一覧からの引き継ぎ）で
   * 共通に使います。描画前は検索欄がまだ無いため、同期的に呼んでも届きません。
   */
  function focusSearchInputSoon(afterFocus: (input: HTMLInputElement | null) => void) {
    requestAnimationFrame(() => {
      const input = searchInput.current;
      input?.focus();
      afterFocus(input);
    });
  }

  useEffect(() => {
    if (!isSearchOpen) return;
    focusSearchInputSoon((input) => {
      if (selectOnOpenRef.current) input?.select();
      selectOnOpenRef.current = true;
    });
  }, [isSearchOpen]);

  /** 検索バーを開いて検索欄へフォーカスします。 */
  function openSearch() {
    setIsSearchOpen(true);
    focusSearchInputSoon((input) => input?.select());
  }

  /**
   * 一覧検索の語を引き継いで検索バーを開きます。
   * 本文に一致する最初の語だけを使い、なければ開きません。
   * フォーカスは検索欄に当てますが、全選択はしません。
   */
  function openSearchWithQuery(
    query: string,
    content: string,
    contentIsMarkdown: boolean,
  ): boolean {
    const terms = splitSearchTerms(query);
    const term = terms.find(
      (candidate) => findMatches(content, candidate, contentIsMarkdown).length > 0,
    );
    if (!term) return false;
    selectOnOpenRef.current = false;
    setSearchQuery(term);
    setActiveMatchIndex(0);
    setIsSearchOpen(true);
    focusSearchInputSoon((input) =>
      input?.setSelectionRange(input.value.length, input.value.length),
    );
    return true;
  }

  /** 検索バーを閉じて、フォーカスをメモエディタへ戻します。 */
  function closeSearch() {
    setIsSearchOpen(false);
    setIsReplaceOpen(false);
    requestAnimationFrame(() => editor.current?.focus());
  }

  /** 検索バー表示中なら検索欄へフォーカスします。移せたら true を返します。 */
  function focusSearchInput(): boolean {
    if (!isSearchOpenRef.current || !searchInput.current) return false;
    searchInput.current.focus();
    return true;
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

  // 操作の時点の一致です。検索を閉じている間はmatchesを計算しないため、
  // 操作が呼ばれたときだけその場で求めます（通常は検索バー表示中だけ呼ばれます）。
  function currentMatches() {
    return isSearchOpen ? matches : findMatches(memo, searchQuery, isMarkdown);
  }

  /** 選択中の一致を1つ進め、端では反対側へ回り込みます。 */
  function moveSearchMatch(direction: -1 | 1) {
    const current = currentMatches();
    if (current.length === 0) return;
    setActiveMatchIndex((index) => nextWrappedIndex(index, direction, current.length));
  }

  /** エディタの範囲を置き換えます（undo履歴に乗ります）。 */
  function insertMemoText(start: number, end: number, text: string) {
    return editor.current?.replaceRange(start, end, text) ?? false;
  }

  /** 選択中の一致を置換後の文字列へ置き換えます（空文字なら削除）。 */
  function replaceCurrentMatch() {
    const current = currentMatches();
    const match = current[selectedMatchIndex];
    if (!match) return;
    if (!insertMemoText(match.start, match.end, replaceText)) return;
    const nextMemo = `${memo.slice(0, match.start)}${replaceText}${memo.slice(match.end)}`;
    const nextMatches = findMatches(nextMemo, searchQuery, isMarkdown);
    const nextMatch = current[selectedMatchIndex + 1];
    const nextMatchStart = nextMatch
      ? nextMatch.start + replaceText.length - (match.end - match.start)
      : current[0]?.start;
    const nextIndex = nextMatches.findIndex((next) => next.start === nextMatchStart);
    setActiveMatchIndex(nextIndex === -1 ? 0 : nextIndex);
  }

  /** すべての一致を置換後の文字列へ置き換えます（空文字なら削除）。 */
  function replaceAllMatches() {
    const current = currentMatches();
    if (current.length === 0) return;
    // 隠れたMarkdown記号に触れる一致はmatchesに入っていないため、
    // 一致範囲だけを1回の変更で置き換えて記号を壊さないようにします。
    // 全文置換にすると触れていない行まで変更扱いになり、カーソルが
    // 末尾へ飛んだり、無関係な番号リストまで振り直されたりします。
    const replaced = editor.current?.replaceRanges(
      current.map((match) => ({ start: match.start, end: match.end, text: replaceText })),
    );
    if (!replaced) return;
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
      const currentIndex = focusable.findIndex((element) => element === document.activeElement);
      // 検索バーの外（エディタなど）にフォーカスがあるときは循環させません。
      // エディタ編集中のTabはタブ文字・インデントとして働くのが正しいためです。
      if (currentIndex === -1) return false;
      event.preventDefault();
      const nextIndex = nextWrappedIndex(currentIndex, event.shiftKey ? -1 : 1, focusable.length);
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
    focusSearchInput,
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
