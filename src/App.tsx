import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { VStack } from "@astryxdesign/core/VStack";
import type { PendingAction } from "./components/AppDialogs";
import "./App.css";

const AppDialogs = lazy(() => import("./components/AppDialogs"));
const NoteList = lazy(() => import("./components/NoteList"));

interface LegacyImportResult {
  sourceFound: boolean;
  imported: number;
  skipped: number;
  failed: number;
  errors: string[];
}

interface NoteDocument {
  filename: string;
  content: string;
}

function App() {
  const [memo, setMemo] = useState("");
  const [savedMemo, setSavedMemo] = useState("");
  const [filename, setFilename] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState("");
  const [importStatus, setImportStatus] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [currentPage, setCurrentPage] = useState<"memo" | "list">("memo");
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [isQuitDialogOpen, setIsQuitDialogOpen] = useState(false);
  const [quitError, setQuitError] = useState("");
  const memoInput = useRef<HTMLTextAreaElement>(null);
  const isDirtyRef = useRef(false);
  const currentPageRef = useRef(currentPage);
  const isQuitDialogOpenRef = useRef(false);
  const allowQuitRef = useRef(false);
  const shortcutActionsRef = useRef({
    save: () => {},
    create: () => {},
    toggleList: () => {},
    escape: () => {},
  });
  const isDirty = memo !== savedMemo;

  useEffect(() => {
    isDirtyRef.current = isDirty;
    currentPageRef.current = currentPage;
    isQuitDialogOpenRef.current = isQuitDialogOpen;
  }, [currentPage, isDirty, isQuitDialogOpen]);

  useEffect(() => {
    if (currentPage === "memo" && !isQuitDialogOpen) memoInput.current?.focus();
    if (currentPage === "list") document.getElementById("note-list-panel")?.focus();
  }, [currentPage, isQuitDialogOpen]);

  useEffect(() => {
    if (!isTauri()) return;

    const appWindow = getCurrentWindow();
    let disposed = false;
    let unlistenFocus: (() => void) | undefined;
    let unlistenClose: (() => void) | undefined;

    void appWindow
      .onFocusChanged(({ payload: focused }) => {
        if (!focused || isQuitDialogOpenRef.current) return;
        if (currentPageRef.current === "memo") {
          memoInput.current?.focus();
        } else {
          document.getElementById("note-list-panel")?.focus();
        }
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
    };
  }, []);

  shortcutActionsRef.current = {
    save: () => void saveMemo(),
    create: requestNewMemo,
    toggleList: () => setCurrentPage((page) => page === "memo" ? "list" : "memo"),
    escape: () => {
      if (currentPageRef.current === "list") {
        setCurrentPage("memo");
        memoInput.current?.focus();
      } else if (isTauri()) {
        void getCurrentWindow().hide();
      }
    },
  };

  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      if (event.isComposing || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const key = event.key.toLowerCase();
      const hasModifier = event.ctrlKey || event.metaKey;
      if (hasModifier && !event.altKey && !event.shiftKey && key === "s") {
        event.preventDefault();
        shortcutActionsRef.current.save();
      } else if (hasModifier && !event.altKey && !event.shiftKey && key === "n") {
        event.preventDefault();
        shortcutActionsRef.current.create();
      } else if (hasModifier && !event.altKey && !event.shiftKey && key === "l") {
        event.preventDefault();
        shortcutActionsRef.current.toggleList();
      } else if (event.key === "Escape" && !hasModifier && !event.altKey && !event.shiftKey) {
        shortcutActionsRef.current.escape();
      }
    }

    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);

  /** 入力中の内容をRustコマンドへ渡して保存します。 */
  async function saveMemo(): Promise<boolean> {
    if (isSaving) return false;

    const content = memo;
    setIsSaving(true);
    setSaveStatus("保存中…");

    try {
      const savedFilename = await invoke<string>("save_note", {
        note: content,
        currentFilename: filename,
      });
      const hasMoreChanges = memoInput.current?.value !== content;
      setFilename(savedFilename);
      setSavedMemo(content);
      setSaveStatus(hasMoreChanges ? "保存しました。続きの変更は未保存です。" : "保存しました");
      return !hasMoreChanges;
    } catch (error) {
      setSaveStatus(error instanceof Error ? error.message : "メモを保存できませんでした。");
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  /** 旧Mayoの標準保存先から未取り込みのメモを複製します。 */
  async function importLegacyNotes() {
    if (isImporting) return;

    setIsImporting(true);
    setImportStatus("旧Mayoのメモを確認しています…");
    try {
      const result = await invoke<LegacyImportResult>("import_legacy_notes");
      if (!result.sourceFound) {
        setImportStatus("旧Mayoの保存フォルダー（%APPDATA%\\Mayo\\notes）が見つかりませんでした。");
        return;
      }

      const summary = `${result.imported}件を取り込み、重複 ${result.skipped}件をスキップしました。`;
      const failures = result.failed > 0 ? ` 失敗 ${result.failed}件。${result.errors.slice(0, 3).join(" ")}` : "";
      setImportStatus(`${summary}${failures}`);
    } catch (error) {
      setImportStatus(error instanceof Error ? error.message : "旧Mayoのメモを取り込めませんでした。");
    } finally {
      setIsImporting(false);
    }
  }

  /** 保存済みメモを保護してから、空の新規メモへ切り替えます。 */
  function applyNewMemo() {
    setMemo("");
    setSavedMemo("");
    setFilename(null);
    setSaveStatus("");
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
    setSaveStatus("保存済み");
    setPendingAction(null);
    setCurrentPage("memo");
  }

  function handleNoteDeleted(deletedFilename: string) {
    if (filename !== deletedFilename) return;
    setFilename(null);
    setSavedMemo("");
    setSaveStatus("保存したメモを削除しました。必要なら保存し直せます。");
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
    allowQuitRef.current = true;
    try {
      await getCurrentWindow().close();
    } catch (error) {
      allowQuitRef.current = false;
      setQuitError(error instanceof Error ? error.message : "アプリを終了できませんでした。");
    }
  }

  function cancelQuit() {
    setIsQuitDialogOpen(false);
    setQuitError("");
  }

  return (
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
            <HStack gap={3} vAlign="center" justify="between" wrap="wrap">
              <VStack gap={0.5}>
                <Heading level={1}>クイックメモ</Heading>
                <Text color="secondary">思いついたことを、すぐ書き留める。</Text>
                {filename && <Text color="secondary">{filename}</Text>}
              </VStack>
              <HStack gap={2} vAlign="center" wrap="wrap">
                {isDirty && <Badge label="未保存" variant="warning" />}
                <Button
                  label="旧版メモを取り込む"
                  variant="secondary"
                  isLoading={isImporting}
                  onClick={importLegacyNotes}
                />
                <Button label="新規メモ" variant="secondary" onClick={requestNewMemo} />
                <Button label="メモ一覧" variant="secondary" onClick={() => setCurrentPage("list")} />
                <Button
                  label="保存"
                  variant="primary"
                  isLoading={isSaving}
                  onClick={saveMemo}
                />
              </HStack>
            </HStack>

            <TextArea
              ref={memoInput}
              label="メモの内容"
              isLabelHidden
              hasAutoFocus
              rows={18}
              value={memo}
              onChange={(value) => {
                setMemo(value);
                setSaveStatus("");
              }}
              placeholder="ここにメモを書き留めます…"
              hasSpellCheck={false}
            />

            <HStack gap={2} vAlign="center" justify="between" wrap="wrap">
              <Text color="secondary" role="status" aria-live="polite">
                {saveStatus || (isDirty ? "未保存の変更があります" : "すぐに書き始められます")}
              </Text>
              <Text color="secondary">{memo.length.toLocaleString("ja-JP")} 文字</Text>
            </HStack>
            {importStatus && <Text color="secondary" role="status" aria-live="polite">{importStatus}</Text>}
          </VStack>
        ) : (
          <Suspense fallback={<Text role="status">メモ一覧を読み込んでいます…</Text>}>
            <NoteList
              onOpenNote={requestOpenNote}
              onCreateNew={requestNewMemo}
              onBack={() => setCurrentPage("memo")}
              onNoteDeleted={handleNoteDeleted}
            />
          </Suspense>
        )}
      </Card>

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
  );
}

export default App;
