import { useEffect, useRef, type RefObject } from "react";
import { hasOpenDialog } from "../dialogOpen";

interface ShortcutActions {
  save: () => void;
  saveAsNew: () => void;
  create: () => void;
  toggleList: () => void;
  find: () => void;
  escape: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
  toggleMarkdown: () => void;
}

interface KeyboardShortcutsOptions {
  actions: ShortcutActions;
  currentPage: "memo" | "list";
  /** ダイアログ表示中はショートカットを無効化するためのrefです。 */
  isDialogOpenRef: RefObject<boolean>;
  isListDialogOpenRef: RefObject<boolean>;
  /** 検索バー表示中のキー操作。処理したら true を返します。 */
  onSearchKeyDown: (event: KeyboardEvent) => boolean;
  /** メモ画面でエディタ／検索バー外からTabで戻る先へフォーカスします。 */
  focusMemoSurface: () => void;
}

/**
 * アプリ全体のキーボードショートカットをまとめたフックです。
 * 最新のアクションをref経由で呼ぶことで、リスナーは一度だけ登録します。
 */
export function useKeyboardShortcuts({
  actions,
  currentPage,
  isDialogOpenRef,
  isListDialogOpenRef,
  onSearchKeyDown,
  focusMemoSurface,
}: KeyboardShortcutsOptions) {
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const onSearchKeyDownRef = useRef(onSearchKeyDown);
  onSearchKeyDownRef.current = onSearchKeyDown;
  const focusMemoSurfaceRef = useRef(focusMemoSurface);
  focusMemoSurfaceRef.current = focusMemoSurface;

  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if (event.isComposing || isDialogOpenRef.current || isListDialogOpenRef.current) return;
      // 通常の打鍵ではDOM検索をしません。ショートカットになりうる
      // キー（修飾キー付き・Tab・Escape）だけ、refが追いつく前の
      // 安全網として開いているダイアログを確認します。
      const mayBeShortcut =
        event.ctrlKey || event.metaKey || event.key === "Tab" || event.key === "Escape";
      if (!mayBeShortcut || hasOpenDialog()) return;
      const key = event.key.toLowerCase();
      const hasModifier = event.ctrlKey || event.metaKey;
      if (
        currentPageRef.current === "memo" &&
        event.key === "Tab" &&
        !hasModifier &&
        !event.altKey
      ) {
        // メモ画面のTabは、エディタのタブ文字・インデントと検索バーの
        // フォーカス循環だけに使います。テーマ切替や文字倍率などの補助UIは
        // Tab順序から外してありますが、スライダーのつまみだけはAstryx側で
        // tabIndexが固定され外せないため、ここで到達を止めます。
        // ただし補助UIやbodyにフォーカスがある状態で止めるだけだと
        // Tabで戻れなくなるため、エディタ（検索表示中は検索欄）へ移します。
        if (onSearchKeyDownRef.current(event)) return;
        const target = event.target;
        const inEditor = target instanceof HTMLElement && target.closest(".cm-content") !== null;
        if (!inEditor) {
          event.preventDefault();
          focusMemoSurfaceRef.current();
        }
        return;
      }
      if (currentPageRef.current === "memo" && onSearchKeyDownRef.current(event)) {
        return;
      } else if (hasModifier && !event.altKey && !event.shiftKey && key === "f") {
        event.preventDefault();
        actionsRef.current.find();
      } else if (hasModifier && !event.altKey && event.shiftKey && key === "s") {
        event.preventDefault();
        actionsRef.current.saveAsNew();
      } else if (hasModifier && !event.altKey && !event.shiftKey && key === "s") {
        event.preventDefault();
        actionsRef.current.save();
      } else if (hasModifier && !event.altKey && !event.shiftKey && key === "n") {
        event.preventDefault();
        actionsRef.current.create();
      } else if (
        currentPageRef.current === "memo" &&
        hasModifier &&
        !event.altKey &&
        event.shiftKey &&
        key === "m"
      ) {
        event.preventDefault();
        actionsRef.current.toggleMarkdown();
      } else if (hasModifier && !event.altKey && !event.shiftKey && key === "l") {
        event.preventDefault();
        actionsRef.current.toggleList();
      } else if (
        currentPageRef.current === "memo" &&
        hasModifier &&
        !event.altKey &&
        (key === "+" || key === "=")
      ) {
        event.preventDefault();
        actionsRef.current.zoomIn();
      } else if (
        currentPageRef.current === "memo" &&
        hasModifier &&
        !event.altKey &&
        !event.shiftKey &&
        key === "-"
      ) {
        event.preventDefault();
        actionsRef.current.zoomOut();
      } else if (
        currentPageRef.current === "memo" &&
        hasModifier &&
        !event.altKey &&
        !event.shiftKey &&
        key === "0"
      ) {
        event.preventDefault();
        actionsRef.current.resetZoom();
      } else if (
        event.key === "Escape" &&
        !hasModifier &&
        !event.altKey &&
        !event.shiftKey &&
        // リストの検索窓では、Escは検索窓側でフォーカスを戻すために使います。
        !(event.target instanceof HTMLElement && event.target.id === "note-search-input")
      ) {
        event.preventDefault();
        actionsRef.current.escape();
      }
    }

    window.addEventListener("keydown", handleShortcut, true);
    return () => window.removeEventListener("keydown", handleShortcut, true);
  }, [isDialogOpenRef, isListDialogOpenRef]);
}
