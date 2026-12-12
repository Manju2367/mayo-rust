import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { HStack } from "@astryxdesign/core/HStack";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { useToast } from "@astryxdesign/core/Toast";
import { Theme } from "@astryxdesign/core/theme";
import { VStack } from "@astryxdesign/core/VStack";
import { mayoTheme } from "./themes/mayo.js";
import lightIcon from "./assets/light.svg";
import darkIcon from "./assets/dark.svg";
import NoteListLoading from "./components/NoteListLoading";
import type { PendingAction } from "./components/AppDialogs";
import { getErrorMessage } from "./errors";
import { exitApp, saveNote, saveNoteAsNew, type NoteDocument } from "./api";
import { useAppUpdate } from "./hooks/useAppUpdate";
import { useThemeMode } from "./hooks/useThemeMode";
import { renderSearchHighlights } from "./search";
import { useMemoSearch } from "./hooks/useMemoSearch";
import SearchToolbar from "./components/SearchToolbar";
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

function App() {
  const [memoPlaceholder, setMemoPlaceholder] = useState<string>(memoPlaceholders[0]);
  const [memo, setMemo] = useState("");
  const [savedMemo, setSavedMemo] = useState("");
  const [filename, setFilename] = useState<string | null>(null);
  const showToast = useToast();
  const [isSaving, setIsSaving] = useState(false);
  const [themeMode, changeThemeMode] = useThemeMode();
  const [currentPage, setCurrentPage] = useState<"memo" | "list">("memo");
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [isQuitDialogOpen, setIsQuitDialogOpen] = useState(false);
  const [quitError, setQuitError] = useState("");
  const {
    availableUpdate,
    isDebugUpdate,
    updateProgress,
    isUpdateDownloading,
    isUpdateReady,
    updateError,
    prepareInstall,
    installIfPending,
    cancelPendingInstall,
    dismissUpdateError,
  } = useAppUpdate();
  const memoInput = useRef<HTMLTextAreaElement>(null);
  const memoEditorRef = useRef<HTMLElement>(null);
  const highlightLayerRef = useRef<HTMLElement>(null);
  const search = useMemoSearch(memo, { memoInput, memoEditor: memoEditorRef, highlightLayer: highlightLayerRef });
  const isDirtyRef = useRef(false);
  const currentPageRef = useRef(currentPage);
  const isQuitDialogOpenRef = useRef(false);
  const isDialogOpenRef = useRef(false);
  const isListDialogOpenRef = useRef(false);
  const onListDialogOpenChange = useCallback((isOpen: boolean) => {
    isListDialogOpenRef.current = isOpen;
  }, []);
  const allowQuitRef = useRef(false);
  const trayQuitRef = useRef(false);
  const shortcutActionsRef = useRef({
    save: () => {},
    saveAsNew: () => {},
    create: () => {},
    toggleList: () => {},
    find: () => {},
    escape: () => {},
  });
  const isDirty = memo !== savedMemo;
  useEffect(() => {
    if (currentPage === "list") search.hideSearch();
  }, [currentPage]);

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
        void exitApp().catch((error: unknown) => {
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
      search.openSearch();
    },
    escape: () => {
      if (search.isSearchOpen) {
        search.closeSearch();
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
      if (currentPageRef.current === "memo" && search.handleSearchKeyDown(event)) {
        return;
      } else if (hasModifier && !event.altKey && !event.shiftKey && key === "f") {
        if (currentPageRef.current !== "memo") return;
        event.preventDefault();
        shortcutActionsRef.current.find();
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

    try {
      const savedFilename = await saveNote(content, filename);
      const hasMoreChanges = memoInput.current?.value !== content;
      setFilename(savedFilename);
      setSavedMemo(content);
      return !hasMoreChanges;
    } catch (error) {
      showToast({
        type: "error",
        body: getErrorMessage(error, "メモの保存に失敗"),
        uniqueID: "save-error",
      });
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

    try {
      const savedFilename = await saveNoteAsNew(content, filename);
      const hasMoreChanges = memoInput.current?.value !== content;
      setFilename(savedFilename);
      setSavedMemo(content);
      return !hasMoreChanges;
    } catch (error) {
      showToast({
        type: "error",
        body: getErrorMessage(error, "新規保存失敗"),
        uniqueID: "save-error",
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
    setPendingAction(null);
    setCurrentPage("memo");
  }

  function handleNoteDeleted(deletedFilename: string) {
    if (filename !== deletedFilename) return;
    setMemo("");
    setFilename(null);
    setSavedMemo("");
  }

  function confirmPendingAction() {
    if (pendingAction?.type === "open") applyOpenNote(pendingAction.note);
    else if (pendingAction?.type === "new") applyNewMemo();
  }

  /** 未保存のメモを保存してからアプリを閉じます。 */
  async function saveAndQuit() {
    setQuitError("");
    if (!(await saveMemo())) {
      setQuitError("保存失敗");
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
    const installResult = await installIfPending();
    if (installResult.attempted) {
      if (installResult.error) setQuitError(installResult.error);
      return;
    }
    if (trayQuitRef.current) {
      try {
        await exitApp();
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
    cancelPendingInstall();
    trayQuitRef.current = false;
    setIsQuitDialogOpen(false);
    setQuitError("");
  }

  async function installUpdate() {
    const result = await prepareInstall(isDirty);
    if (result === "needs-confirmation") {
      setQuitError("");
      setIsQuitDialogOpen(true);
    } else if (result === "ready") {
      await closeApp();
    }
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
                      <Button label="閉じる" variant="secondary" onClick={dismissUpdateError} />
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
              </HStack>
              {search.isSearchOpen && <SearchToolbar search={search} />}
            </HStack>

            <VStack
              ref={memoEditorRef}
              className={`memo-editor-layer${search.isSearchOpen && search.matches.length > 0 ? " is-search-highlighting" : ""}`}
              width="100%"
            >
              <TextArea
                ref={memoInput}
                controlClassName="memo-editor-control"
                label="メモの内容"
                isLabelHidden
                rows={18}
                value={memo}
                onChange={setMemo}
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
              {search.isSearchOpen && search.matches.length > 0 && (
                <Text
                  ref={highlightLayerRef}
                  as="p"
                  className="memo-highlight-layer"
                  aria-hidden="true"
                >
                  {renderSearchHighlights(memo, search.matches, search.selectedMatchIndex)}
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
