import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { HStack } from "@astryxdesign/core/HStack";
import { IconButton } from "@astryxdesign/core/IconButton";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { Theme } from "@astryxdesign/core/theme";
import { VStack } from "@astryxdesign/core/VStack";
import { mayoTheme } from "./themes/mayo.js";
import lightIcon from "./assets/light.svg";
import darkIcon from "./assets/dark.svg";
import arrowIcon from "./assets/arrow.svg";
import chevronIcon from "./assets/chevron.svg";
import closeIcon from "./assets/close.svg";
import replaceIcon from "./assets/replace.svg";
import replaceAllIcon from "./assets/replaceAll.svg";
import NoteListLoading from "./components/NoteListLoading";
import type { PendingAction } from "./components/AppDialogs";
import { getErrorMessage } from "./errors";
import "./App.css";

const AppDialogs = lazy(() => import("./components/AppDialogs"));
const NoteList = lazy(() => import("./components/NoteList"));
const memoPlaceholders = [
  "メモを書き留める",
  "ささっとメモる",
  "何を書こうか？",
  "何か書いてみよう",
  "メモメモ…",
  "マヨってる？",
  "アイデアを書き残す",
  "忘れないようにメモしよう",
  "何を書こうとしてたんだっけ…？",
  "未来の自分へ",
] as const;

function randomMemoPlaceholder() {
  return memoPlaceholders[Math.floor(Math.random() * memoPlaceholders.length)];
}

/** Returns the UTF-16 ranges of case-insensitive matches in the memo text. */
function findMatches(text: string, query: string) {
  if (query === "") return [];
  const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matcher = new RegExp(escapedQuery, "giu");
  return Array.from(text.matchAll(matcher), (match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
}

/** Renders matching text ranges as marks while preserving the memo's whitespace. */
function renderSearchHighlights(
  text: string,
  matches: Array<{ start: number; end: number }>,
  activeMatchIndex: number,
): ReactNode {
  const parts: ReactNode[] = [];
  let previousEnd = 0;

  matches.forEach((match, index) => {
    if (match.start > previousEnd) parts.push(text.slice(previousEnd, match.start));
    parts.push(
      <mark className="memo-search-highlight" data-active={index === activeMatchIndex} key={match.start}>
        {text.slice(match.start, match.end)}
      </mark>,
    );
    previousEnd = match.end;
  });

  if (previousEnd < text.length) parts.push(text.slice(previousEnd));
  return parts;
}

interface NoteDocument {
  filename: string;
  content: string;
}

interface SaveStatus {
  kind: "info" | "error";
  message: string;
}

function App() {
  const [memoPlaceholder, setMemoPlaceholder] = useState<string>(memoPlaceholders[0]);
  const [memo, setMemo] = useState("");
  const [savedMemo, setSavedMemo] = useState("");
  const [filename, setFilename] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [themeMode, setThemeMode] = useState<"light" | "dark">("light");
  const [currentPage, setCurrentPage] = useState<"memo" | "list">("memo");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isReplaceOpen, setIsReplaceOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [isQuitDialogOpen, setIsQuitDialogOpen] = useState(false);
  const [quitError, setQuitError] = useState("");
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const [isDebugUpdate, setIsDebugUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<number | null>(null);
  const [isUpdateDownloading, setIsUpdateDownloading] = useState(false);
  const [isUpdateReady, setIsUpdateReady] = useState(false);
  const [updateError, setUpdateError] = useState("");
  const memoInput = useRef<HTMLTextAreaElement>(null);
  const memoEditorRef = useRef<HTMLElement>(null);
  const highlightLayerRef = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const previousMatchButton = useRef<HTMLButtonElement>(null);
  const nextMatchButton = useRef<HTMLButtonElement>(null);
  const replaceButton = useRef<HTMLButtonElement>(null);
  const replaceAllButton = useRef<HTMLButtonElement>(null);
  const closeSearchButton = useRef<HTMLButtonElement>(null);
  const toggleReplaceButton = useRef<HTMLButtonElement>(null);
  const isDirtyRef = useRef(false);
  const currentPageRef = useRef(currentPage);
  const isSearchOpenRef = useRef(isSearchOpen);
  const isReplaceOpenRef = useRef(isReplaceOpen);
  const isQuitDialogOpenRef = useRef(false);
  const isDialogOpenRef = useRef(false);
  const isListDialogOpenRef = useRef(false);
  const onListDialogOpenChange = useCallback((isOpen: boolean) => {
    isListDialogOpenRef.current = isOpen;
  }, []);
  const allowQuitRef = useRef(false);
  const trayQuitRef = useRef(false);
  const installUpdateAfterQuitRef = useRef(false);
  const shortcutActionsRef = useRef({
    save: () => {},
    saveAsNew: () => {},
    create: () => {},
    toggleList: () => {},
    find: () => {},
    escape: () => {},
  });
  const isDirty = memo !== savedMemo;
  const matches = useMemo(() => findMatches(memo, searchQuery), [memo, searchQuery]);
  const selectedMatchIndex = matches.length === 0 ? 0 : activeMatchIndex % matches.length;
  isSearchOpenRef.current = isSearchOpen;
  isReplaceOpenRef.current = isReplaceOpen;

  useLayoutEffect(() => {
    const input = memoInput.current;
    const layer = highlightLayerRef.current;
    const editor = memoEditorRef.current;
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
  }, [isSearchOpen, matches, memo, selectedMatchIndex]);

  useEffect(() => {
    if (!isSearchOpen) return;
    requestAnimationFrame(() => {
      searchInput.current?.focus();
      searchInput.current?.select();
    });
  }, [isSearchOpen]);

  useEffect(() => {
    if (currentPage === "list") {
      setIsSearchOpen(false);
      setIsReplaceOpen(false);
    }
  }, [currentPage]);

  useEffect(() => {
    void invoke<"light" | "dark">("load_theme_mode")
      .then(setThemeMode)
      .catch((error: unknown) => console.error("テーマ設定を読み込めませんでした。", error));
  }, []);

  useEffect(() => {
    if (!isTauri()) return;

    let disposed = false;
    let updateToClose: Update | null = null;
    let debugProgressTimer: number | undefined;
    void (async () => {
      const debugUpdateRequested = await invoke<boolean>("debug_update_requested");
      if (disposed) return;
      if (debugUpdateRequested) {
        setIsDebugUpdate(true);
        setUpdateProgress(0);
        setIsUpdateDownloading(true);
        let progress = 0;
        debugProgressTimer = window.setInterval(() => {
          progress = Math.min(progress + 10, 100);
          setUpdateProgress(progress);
          if (progress === 100) {
            window.clearInterval(debugProgressTimer);
            debugProgressTimer = undefined;
            setIsUpdateDownloading(false);
            setIsUpdateReady(true);
          }
        }, 250);
        return;
      }
      if (import.meta.env.DEV) return;

      const update = await check();
      if (disposed) {
        await update?.close();
        return;
      }
      if (!update) return;
      updateToClose = update;
      setAvailableUpdate(update);
      setIsUpdateDownloading(true);
      let totalBytes: number | undefined;
      let downloadedBytes = 0;
      await update.download((event) => {
        if (event.event === "Started") {
          totalBytes = event.data.contentLength;
          setUpdateProgress(totalBytes ? 0 : null);
        } else if (event.event === "Progress") {
          downloadedBytes += event.data.chunkLength;
          setUpdateProgress(totalBytes ? Math.min(100, Math.round(downloadedBytes / totalBytes * 100)) : null);
        } else if (event.event === "Finished") {
          setUpdateProgress(100);
        }
      });
      if (!disposed) {
        setIsUpdateDownloading(false);
        setIsUpdateReady(true);
      }
    })().catch((error: unknown) => {
      if (!disposed) {
        setIsUpdateDownloading(false);
        setUpdateError(getErrorMessage(error, "アップデートを確認できませんでした。"));
      }
    });

    return () => {
      disposed = true;
      if (debugProgressTimer !== undefined) window.clearInterval(debugProgressTimer);
      if (updateToClose && !isUpdateReady) void updateToClose.close();
    };
  }, []);

  async function changeThemeMode(mode: "light" | "dark") {
    setThemeMode(mode);
    try {
      await invoke("save_theme_mode", { mode });
    } catch (error) {
      console.error("テーマ設定を保存できませんでした。", error);
    }
  }

  useEffect(() => {
    isDirtyRef.current = isDirty;
    currentPageRef.current = currentPage;
    isQuitDialogOpenRef.current = isQuitDialogOpen;
    isDialogOpenRef.current = isQuitDialogOpen || pendingAction !== null;
  }, [currentPage, isDirty, isQuitDialogOpen, pendingAction]);

  useEffect(() => {
    if (!document.hasFocus()) return;
    if (currentPage === "memo" && !isQuitDialogOpen) memoInput.current?.focus();
    if (currentPage === "list") document.getElementById("note-list-panel")?.focus();
  }, [currentPage, isQuitDialogOpen]);

  useEffect(() => {
    if (!isTauri()) return;

    const appWindow = getCurrentWindow();
    let disposed = false;
    let unlistenFocus: (() => void) | undefined;
    let unlistenClose: (() => void) | undefined;
    let unlistenTrayQuit: (() => void) | undefined;
    let unlistenWindowShown: (() => void) | undefined;

    function focusCurrentPage() {
      requestAnimationFrame(() => {
        if (isQuitDialogOpenRef.current) return;
        if (currentPageRef.current === "memo") {
          memoInput.current?.focus();
        } else {
          document.getElementById("note-list-panel")?.focus();
        }
      });
    }

    function focusShownWindow() {
      focusCurrentPage();
    }

    void listen("window-shown", focusShownWindow).then((stopListening) => {
      if (disposed) stopListening();
      else unlistenWindowShown = stopListening;
    });

    void appWindow.isFocused().then((focused) => {
      if (focused) focusCurrentPage();
    });

    void listen("tray-quit-request", () => {
      trayQuitRef.current = true;
      void appWindow.show();
      void appWindow.setFocus();
      if (isDirtyRef.current) {
        setQuitError("");
        setIsQuitDialogOpen(true);
      } else {
        void invoke("exit_app").catch((error: unknown) => {
          setQuitError(getErrorMessage(error, "アプリを終了できませんでした。"));
          setIsQuitDialogOpen(true);
        });
      }
    }).then((stopListening) => {
      if (disposed) stopListening();
      else unlistenTrayQuit = stopListening;
    });

    void appWindow
      .onFocusChanged(({ payload: focused }) => {
        if (!focused) {
          void appWindow.hide();
          return;
        }
        focusCurrentPage();
      })
      .then((stopListening) => {
        if (disposed) stopListening();
        else unlistenFocus = stopListening;
      });

    void appWindow
      .onCloseRequested((event) => {
        if (allowQuitRef.current || !isDirtyRef.current) return;
        event.preventDefault();
        setQuitError("");
        setIsQuitDialogOpen(true);
      })
      .then((stopListening) => {
        if (disposed) stopListening();
        else unlistenClose = stopListening;
      });

    return () => {
      disposed = true;
      unlistenFocus?.();
      unlistenClose?.();
      unlistenTrayQuit?.();
      unlistenWindowShown?.();
    };
  }, []);

  shortcutActionsRef.current = {
    save: () => void saveMemo(),
    saveAsNew: () => void saveMemoAsNew(),
    create: requestNewMemo,
    toggleList: () => setCurrentPage((page) => page === "memo" ? "list" : "memo"),
    find: () => {
      if (currentPageRef.current !== "memo") return;
      setIsSearchOpen(true);
      requestAnimationFrame(() => {
        searchInput.current?.focus();
        searchInput.current?.select();
      });
    },
    escape: () => {
      if (isSearchOpenRef.current) {
        closeSearch();
      } else if (currentPageRef.current === "list") {
        setCurrentPage("memo");
        memoInput.current?.focus();
      } else if (isTauri()) {
        void getCurrentWindow().hide();
      }
    },
  };

  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      const hasOpenDialog = document.querySelector("dialog[open]") !== null;
      if (event.isComposing || isDialogOpenRef.current || isListDialogOpenRef.current || hasOpenDialog) return;
      const key = event.key.toLowerCase();
      const hasModifier = event.ctrlKey || event.metaKey;
      if (hasModifier && !event.altKey && !event.shiftKey && key === "z"
        && (document.activeElement === replaceButton.current || document.activeElement === replaceAllButton.current)) {
        event.preventDefault();
        const undoFocusTarget = document.activeElement;
        memoInput.current?.focus();
        document.execCommand("undo");
        if (undoFocusTarget instanceof HTMLElement) undoFocusTarget.focus();
      } else if (hasModifier && !event.altKey && !event.shiftKey && key === "f") {
        if (currentPageRef.current !== "memo") return;
        event.preventDefault();
        shortcutActionsRef.current.find();
      } else if (isSearchOpenRef.current && currentPageRef.current === "memo" && event.key === "Tab") {
        const focusable = [
          searchInput.current,
          ...(isReplaceOpenRef.current ? [replaceInput.current, replaceButton.current, replaceAllButton.current] : []),
          previousMatchButton.current,
          nextMatchButton.current,
          closeSearchButton.current,
          toggleReplaceButton.current,
        ].filter((element): element is HTMLButtonElement | HTMLInputElement => element !== null);
        if (focusable.length === 0) return;
        event.preventDefault();
        const currentIndex = focusable.findIndex((element) => element === document.activeElement);
        const nextIndex = currentIndex === -1
          ? (event.shiftKey ? focusable.length - 1 : 0)
          : (currentIndex + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length;
        focusable[nextIndex]?.focus();
      } else if (hasModifier && !event.altKey && event.shiftKey && key === "s") {
        event.preventDefault();
        shortcutActionsRef.current.saveAsNew();
      } else if (hasModifier && !event.altKey && !event.shiftKey && key === "s") {
        event.preventDefault();
        shortcutActionsRef.current.save();
      } else if (hasModifier && !event.altKey && !event.shiftKey && key === "n") {
        event.preventDefault();
        shortcutActionsRef.current.create();
      } else if (hasModifier && !event.altKey && !event.shiftKey && key === "l") {
        event.preventDefault();
        shortcutActionsRef.current.toggleList();
      } else if (event.key === "Escape" && !hasModifier && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        shortcutActionsRef.current.escape();
      }
    }

    window.addEventListener("keydown", handleShortcut, true);
    return () => window.removeEventListener("keydown", handleShortcut, true);
  }, []);

  /** 入力中の内容をRustコマンドへ渡して保存します。 */
  async function saveMemo(): Promise<boolean> {
    if (isSaving) return false;

    const content = memo;
    setIsSaving(true);
    setSaveStatus({ kind: "info", message: "保存中…" });

    try {
      const savedFilename = await invoke<string>("save_note", {
        note: content,
        currentFilename: filename,
      });
      const hasMoreChanges = memoInput.current?.value !== content;
      setFilename(savedFilename);
      setSavedMemo(content);
      setSaveStatus({
        kind: "info",
        message: hasMoreChanges ? "保存しました。続きの変更は未保存です。" : "保存しました",
      });
      return !hasMoreChanges;
    } catch (error) {
      setSaveStatus({ kind: "error", message: getErrorMessage(error, "メモを保存できませんでした。") });
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  /** 現在のメモを新しいファイルへ保存し、そのファイルを開いた状態にします。 */
  async function saveMemoAsNew(): Promise<boolean> {
    if (filename === null) return saveMemo();
    if (isSaving) return false;

    const content = memo;
    setIsSaving(true);
    setSaveStatus({ kind: "info", message: "新しいメモを保存中…" });

    try {
      const savedFilename = await invoke<string>("save_note_as_new", {
        note: content,
        currentFilename: filename,
      });
      const hasMoreChanges = memoInput.current?.value !== content;
      setFilename(savedFilename);
      setSavedMemo(content);
      setSaveStatus({
        kind: "info",
        message: hasMoreChanges
          ? "新しいメモを保存しました。続きの変更は未保存です。"
          : "新しいメモを保存しました。",
      });
      return !hasMoreChanges;
    } catch (error) {
      setSaveStatus({
        kind: "error",
        message: getErrorMessage(error, "新しいメモを保存できませんでした。"),
      });
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  /** 保存済みメモを保護してから、空の新規メモへ切り替えます。 */
  function applyNewMemo() {
    setMemo("");
    setSavedMemo("");
    setFilename(null);
    setMemoPlaceholder(randomMemoPlaceholder());
    setSaveStatus(null);
    setPendingAction(null);
    setCurrentPage("memo");
    memoInput.current?.focus();
  }

  /** 未保存の変更があれば確認し、新規メモへ移ります。 */
  function requestNewMemo() {
    if (isSaving) return;
    if (isDirty) {
      setPendingAction({ type: "new" });
      return;
    }
    applyNewMemo();
  }

  /** メモ一覧から受け取った文書を、未保存確認の後で表示します。 */
  function requestOpenNote(note: NoteDocument) {
    if (isDirty) {
      setPendingAction({ type: "open", note });
      return;
    }
    applyOpenNote(note);
  }

  function applyOpenNote(note: NoteDocument) {
    setMemo(note.content);
    setSavedMemo(note.content);
    setFilename(note.filename);
    setSaveStatus(null);
    setPendingAction(null);
    setCurrentPage("memo");
  }

  function handleNoteDeleted(deletedFilename: string) {
    if (filename !== deletedFilename) return;
    setMemo("");
    setFilename(null);
    setSavedMemo("");
    setSaveStatus({ kind: "info", message: "保存したメモを削除しました。必要なら保存し直せます。" });
  }

  function confirmPendingAction() {
    if (pendingAction?.type === "open") applyOpenNote(pendingAction.note);
    else if (pendingAction?.type === "new") applyNewMemo();
  }

  /** 未保存のメモを保存してからアプリを閉じます。 */
  async function saveAndQuit() {
    setQuitError("");
    if (!(await saveMemo())) {
      setQuitError("保存できませんでした。内容を確認して、もう一度お試しください。");
      return;
    }
    await closeApp();
  }

  /** 未保存内容を破棄してアプリを閉じます。 */
  async function discardAndQuit() {
    setQuitError("");
    await closeApp();
  }

  async function closeApp() {
    if (installUpdateAfterQuitRef.current && availableUpdate) {
      try {
        await availableUpdate.install();
      } catch (error) {
        installUpdateAfterQuitRef.current = false;
        const message = getErrorMessage(error, "アップデートを適用できませんでした。");
        setQuitError(message);
        setUpdateError(message);
      }
      return;
    }
    if (trayQuitRef.current) {
      try {
        await invoke("exit_app");
      } catch (error) {
        setQuitError(getErrorMessage(error, "アプリを終了できませんでした。"));
      }
      return;
    }
    allowQuitRef.current = true;
    try {
      await getCurrentWindow().close();
    } catch (error) {
      allowQuitRef.current = false;
      setQuitError(getErrorMessage(error, "アプリを終了できませんでした。"));
    }
  }

  function cancelQuit() {
    installUpdateAfterQuitRef.current = false;
    trayQuitRef.current = false;
    setIsQuitDialogOpen(false);
    setQuitError("");
  }

  async function installUpdate() {
    if (isDebugUpdate) {
      await deferUpdate();
      return;
    }
    if (!availableUpdate) return;
    setUpdateError("");
    if (isDirty) {
      installUpdateAfterQuitRef.current = true;
      setQuitError("");
      setIsQuitDialogOpen(true);
      return;
    }
    installUpdateAfterQuitRef.current = true;
    await closeApp();
  }

  async function deferUpdate() {
    const update = availableUpdate;
    setAvailableUpdate(null);
    setIsDebugUpdate(false);
    setIsUpdateReady(false);
    setUpdateError("");
    if (update) await update.close();
  }

  /** Closes the search controls and restores focus to the memo editor. */
  function closeSearch() {
    setIsSearchOpen(false);
    setIsReplaceOpen(false);
    requestAnimationFrame(() => memoInput.current?.focus());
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
    const inserted = document.execCommand("insertText", false, text);
    if (previousFocus instanceof HTMLElement) previousFocus.focus();
    return inserted;
  }

  /** Replaces the active match with the non-empty replacement text. */
  function replaceCurrentMatch() {
    const match = matches[selectedMatchIndex];
    if (!match || replaceText === "") return;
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

  /** Replaces every current match with the non-empty replacement text. */
  function replaceAllMatches() {
    if (matches.length === 0 || replaceText === "") return;
    const escapedQuery = searchQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const nextMemo = memo.replace(new RegExp(escapedQuery, "giu"), () => replaceText);
    if (!insertMemoText(0, memo.length, nextMemo)) return;
    setActiveMatchIndex(0);
  }

  return (
    <Theme theme={mayoTheme} mode={themeMode}>
    <VStack
      as="main"
      className="app-shell"
      width="100%"
      minHeight="100vh"
      padding={4}
      hAlign="center"
      justify="center"
      gap={3}
    >
      <Card width="100%" maxWidth="48rem">
        {currentPage === "memo" ? (
          <VStack gap={3}>
            <HStack gap={3} vAlign="center" justify="between">
              <HStack gap={2} vAlign="center">
                <img className="mayo-logo" src="/icon-bg-512.png" alt="" />
                <Text type="large" weight="bold">Mayo</Text>
              </HStack>
              <HStack gap={2} vAlign="center">
                {(availableUpdate !== null || isDebugUpdate || updateError !== "") && (
                  <HStack className="update-header-status" gap={2} vAlign="center">
                    {(isUpdateDownloading || updateError) && (
                      <Text color="secondary" role={updateError ? "alert" : undefined}>
                        {updateError ? "更新を適用できませんでした" : "更新をダウンロード中"}
                      </Text>
                    )}
                    {isUpdateDownloading && (
                      <VStack className="update-progress-slot" gap={0}>
                        <ProgressBar
                          label="アップデートのダウンロード"
                          value={updateProgress ?? 0}
                          isIndeterminate={updateProgress === null}
                          isLabelHidden
                          hasValueLabel={updateProgress !== null}
                        />
                      </VStack>
                    )}
                    {isUpdateReady && (
                      <Button label="更新する" variant="primary" onClick={() => void installUpdate()} />
                    )}
                    {updateError && (
                      <Button label="閉じる" variant="secondary" onClick={() => setUpdateError("")} />
                    )}
                  </HStack>
                )}
                <Button
                  className="theme-toggle"
                  label={themeMode === "light" ? "ダークモードに切り替え" : "ライトモードに切り替え"}
                  isIconOnly
                  icon={<img src={themeMode === "light" ? lightIcon : darkIcon} alt="" />}
                  variant="secondary"
                  onClick={() => void changeThemeMode(themeMode === "light" ? "dark" : "light")}
                />
              </HStack>
            </HStack>
            <HStack className="memo-file-heading" gap={2}>
              <HStack className="memo-file-info" gap={2} vAlign="end">
                <Text>{filename ?? "新規メモ"}</Text>
                {isDirty
                  ? <Badge label="＊ 未保存" variant="red" />
                  : filename && <Badge label="✓ 保存済み" variant="success" />}
                {saveStatus && (
                  <Text
                    className={`save-status${saveStatus.kind === "error" ? " is-error" : ""}`}
                    role={saveStatus.kind === "error" ? "alert" : "status"}
                    aria-live="polite"
                  >
                    {saveStatus.message}
                  </Text>
                )}
              </HStack>
              {isSearchOpen && (
                <VStack className={`memo-search-toolbar${isReplaceOpen ? " is-replace-open" : ""}`} gap={1}>
                  <HStack className="memo-search-controls" gap={1} vAlign="center" wrap="wrap">
                    <TextInput
                      ref={searchInput}
                      containerClassName="memo-search-input"
                      size="sm"
                      label="検索"
                      isLabelHidden
                      type="search"
                      placeholder="検索"
                      value={searchQuery}
                      onChange={(value) => {
                        setSearchQuery(value);
                        setActiveMatchIndex(0);
                      }}
                      onEnter={() => moveSearchMatch(1)}
                    />
                    <Text className="memo-search-count" color="secondary" aria-live="polite">
                      {matches.length === 0
                        ? "一致なし"
                        : `${selectedMatchIndex + 1} / ${matches.length}`}
                    </Text>
                    <Tooltip content="前へ" focusTrigger="never" touchTrigger="none">
                      <IconButton
                        ref={previousMatchButton}
                        label="前へ"
                        size="sm"
                        icon={<img className="memo-search-icon memo-search-icon--previous" src={arrowIcon} alt="" />}
                        variant="secondary"
                        isDisabled={matches.length === 0}
                        onClick={() => moveSearchMatch(-1)}
                      />
                    </Tooltip>
                    <Tooltip content="次へ" focusTrigger="never" touchTrigger="none">
                      <IconButton
                        ref={nextMatchButton}
                        label="次へ"
                        size="sm"
                        icon={<img className="memo-search-icon memo-search-icon--next" src={arrowIcon} alt="" />}
                        variant="secondary"
                        isDisabled={matches.length === 0}
                        onClick={() => moveSearchMatch(1)}
                      />
                    </Tooltip>
                    <Tooltip content="閉じる" focusTrigger="never" touchTrigger="none">
                      <IconButton
                        ref={closeSearchButton}
                        label="閉じる"
                        size="sm"
                        icon={<img className="memo-search-icon" src={closeIcon} alt="" />}
                        variant="secondary"
                        onClick={closeSearch}
                      />
                    </Tooltip>
                  </HStack>
                  {isReplaceOpen && (
                    <HStack className="memo-replace-controls" gap={1} vAlign="center" wrap="wrap">
                      <TextInput
                        ref={replaceInput}
                        containerClassName="memo-replace-input"
                        size="sm"
                        label="置換後の文字列"
                        isLabelHidden
                        placeholder="置換後の文字列"
                        value={replaceText}
                        onChange={setReplaceText}
                      />
                      <Tooltip content="置換" focusTrigger="never" touchTrigger="none">
                        <IconButton
                          ref={replaceButton}
                          label="置換"
                          size="sm"
                          icon={<img className="memo-search-icon" src={replaceIcon} alt="" />}
                          variant="secondary"
                          isDisabled={matches.length === 0 || replaceText === ""}
                          onClick={replaceCurrentMatch}
                        />
                      </Tooltip>
                      <Tooltip content="すべて置換" focusTrigger="never" touchTrigger="none">
                        <IconButton
                          ref={replaceAllButton}
                          label="すべて置換"
                          size="sm"
                          icon={<img className="memo-search-icon" src={replaceAllIcon} alt="" />}
                          variant="secondary"
                          isDisabled={matches.length === 0 || replaceText === ""}
                          onClick={replaceAllMatches}
                        />
                      </Tooltip>
                    </HStack>
                  )}
                  <Tooltip
                    content={isReplaceOpen ? "置換を閉じる" : "置換を開く"}
                    focusTrigger="never"
                    touchTrigger="none"
                  >
                    <IconButton
                      ref={toggleReplaceButton}
                      className="memo-replace-toggle"
                      label={isReplaceOpen ? "置換を閉じる" : "置換を開く"}
                      size="sm"
                      icon={
                        <img
                          className={`memo-search-icon${isReplaceOpen ? " memo-search-icon--expanded" : ""}`}
                          src={chevronIcon}
                          alt=""
                        />
                      }
                      variant="secondary"
                      onClick={() => {
                        if (isReplaceOpen) {
                          setIsReplaceOpen(false);
                          requestAnimationFrame(() => toggleReplaceButton.current?.focus());
                        } else {
                          setIsReplaceOpen(true);
                          requestAnimationFrame(() => replaceInput.current?.focus());
                        }
                      }}
                    />
                  </Tooltip>
                </VStack>
              )}
            </HStack>

            <VStack
              ref={memoEditorRef}
              className={`memo-editor-layer${isSearchOpen && matches.length > 0 ? " is-search-highlighting" : ""}`}
              width="100%"
            >
              <TextArea
                ref={memoInput}
                controlClassName="memo-editor-control"
                label="メモの内容"
                isLabelHidden
                rows={18}
                value={memo}
                onChange={(value) => {
                  setMemo(value);
                  setSaveStatus(null);
                }}
                onScroll={(event) => {
                  const layer = highlightLayerRef.current;
                  if (!layer) return;
                  layer.scrollTop = event.currentTarget.scrollTop;
                  layer.scrollLeft = event.currentTarget.scrollLeft;
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Tab") return;
                  event.preventDefault();
                  const input = memoInput.current;
                  if (!input) return;
                  const start = input.selectionStart;
                  const end = input.selectionEnd;
                  const nextValue = `${memo.slice(0, start)}\t${memo.slice(end)}`;
                  setMemo(nextValue);
                  requestAnimationFrame(() => input.setSelectionRange(start + 1, start + 1));
                }}
                placeholder={memoPlaceholder}
                hasSpellCheck={false}
              />
              {isSearchOpen && matches.length > 0 && (
                <Text
                  ref={highlightLayerRef}
                  as="p"
                  className="memo-highlight-layer"
                  aria-hidden="true"
                >
                  {renderSearchHighlights(memo, matches, selectedMatchIndex)}
                </Text>
              )}
            </VStack>

          </VStack>
        ) : (
          <Suspense fallback={<NoteListLoading />}>
            <NoteList
              onOpenNote={requestOpenNote}
              onCreateNew={requestNewMemo}
              onNoteDeleted={handleNoteDeleted}
              onDialogOpenChange={onListDialogOpenChange}
            />
          </Suspense>
        )}
        <HStack className="app-footer" justify="between" vAlign="center" wrap="wrap">
          <Text color="secondary">
            {currentPage === "memo" ? (
              <> <kbd>Ctrl+S</kbd> 保存　|　<kbd>Ctrl+Shift+S</kbd> 新規メモ保存　|　<kbd>Ctrl+N</kbd> 新規　|　<kbd>Ctrl+F</kbd> 検索 </>
            ) : (
              <><kbd>↑</kbd><kbd>↓</kbd> 選択　|　<kbd>Enter</kbd> 開く　|　<kbd>D</kbd> 削除　|　<kbd>Ctrl+Shift+D</kbd> 即時削除</>
            )}
          </Text>
          {currentPage === "memo" && <Text color="secondary">{memo.length.toLocaleString("ja-JP")} 文字</Text>}
        </HStack>
      </Card>
      <Text className="page-shortcuts" color="secondary">
        {currentPage === "memo"
          ? <><kbd>Esc</kbd> 閉じる　|　<kbd>Ctrl+L</kbd> メモ一覧</>
          : <><kbd>Esc</kbd> | <kbd>Ctrl+L</kbd> 戻る</>}
      </Text>

      {(pendingAction !== null || isQuitDialogOpen) && (
        <Suspense fallback={null}>
          <AppDialogs
            pendingAction={pendingAction}
            onCancelPendingAction={() => setPendingAction(null)}
            onConfirmPendingAction={confirmPendingAction}
            isQuitDialogOpen={isQuitDialogOpen}
            quitError={quitError}
            isSaving={isSaving}
            onSaveAndQuit={saveAndQuit}
            onDiscardAndQuit={discardAndQuit}
            onCancelQuit={cancelQuit}
          />
        </Suspense>
      )}
    </VStack>
    </Theme>
  );
}

export default App;
