import { useState, type RefObject } from "react";
import { useToast } from "@astryxdesign/core/Toast";
import { saveNote, saveNoteAsNew, type NoteDocument } from "../api";
import type { PendingAction } from "../components/AppDialogs";
import { getErrorMessage } from "../errors";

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

interface MemoDocumentOptions {
  memoInput: RefObject<HTMLTextAreaElement | null>;
  /** 新規メモや開いたメモを表示するときに、メモ画面へ切り替えます。 */
  onShowMemo: () => void;
}

/**
 * 編集中メモの状態（内容・ファイル名・未保存かどうか・保存中）と、
 * 保存・新規・開く・削除時の切り替えをまとめたフックです。
 * 未保存のまま切り替えようとしたときの確認待ち状態もここで持ちます。
 */
export function useMemoDocument({ memoInput, onShowMemo }: MemoDocumentOptions) {
  const [placeholder, setPlaceholder] = useState<string>(memoPlaceholders[0]);
  const [memo, setMemo] = useState("");
  const [savedMemo, setSavedMemo] = useState("");
  const [filename, setFilename] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const showToast = useToast();

  const isDirty = memo !== savedMemo;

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
    setPlaceholder(randomMemoPlaceholder());
    setPendingAction(null);
    onShowMemo();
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
    onShowMemo();
  }

  /** 開いているメモが一覧から削除されたら、空の新規メモに戻します。 */
  function handleNoteDeleted(deletedFilename: string) {
    if (filename !== deletedFilename) return;
    setMemo("");
    setFilename(null);
    setSavedMemo("");
  }

  /** 未保存確認ダイアログで「破棄して進む」が選ばれたときの処理です。 */
  function confirmPendingAction() {
    if (pendingAction?.type === "open") applyOpenNote(pendingAction.note);
    else if (pendingAction?.type === "new") applyNewMemo();
  }

  /** 未保存確認ダイアログをキャンセルします。 */
  function cancelPendingAction() {
    setPendingAction(null);
  }

  return {
    memo,
    setMemo,
    filename,
    isDirty,
    isSaving,
    placeholder,
    pendingAction,
    saveMemo,
    saveMemoAsNew,
    requestNewMemo,
    requestOpenNote,
    handleNoteDeleted,
    confirmPendingAction,
    cancelPendingAction,
  };
}
