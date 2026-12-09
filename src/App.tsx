import { useEffect, useRef, useState } from "react";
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
import "./App.css";

interface LegacyImportResult {
  sourceFound: boolean;
  imported: number;
  skipped: number;
  failed: number;
  errors: string[];
}

function App() {
  const [memo, setMemo] = useState("");
  const [savedMemo, setSavedMemo] = useState("");
  const [filename, setFilename] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState("");
  const [importStatus, setImportStatus] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const memoInput = useRef<HTMLTextAreaElement>(null);
  const isDirty = memo !== savedMemo;

  useEffect(() => {
    if (!isTauri()) return;

    let disposed = false;
    let unlisten: (() => void) | undefined;

    void getCurrentWindow()
      .onFocusChanged(({ payload: focused }) => {
        if (focused) memoInput.current?.focus();
      })
      .then((stopListening) => {
        if (disposed) stopListening();
        else unlisten = stopListening;
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  /** 入力中の内容をRustコマンドへ渡して保存します。 */
  async function saveMemo() {
    if (isSaving) return;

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
    } catch (error) {
      setSaveStatus(error instanceof Error ? error.message : "メモを保存できませんでした。");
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
  function createNewMemo() {
    if (isSaving) return;
    if (isDirty && !window.confirm("入力中の内容を破棄して、新しいメモを作成しますか？")) return;
    setMemo("");
    setSavedMemo("");
    setFilename(null);
    setSaveStatus("");
    memoInput.current?.focus();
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
              <Button label="新規メモ" variant="secondary" onClick={createNewMemo} />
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
      </Card>
    </VStack>
  );
}

export default App;
