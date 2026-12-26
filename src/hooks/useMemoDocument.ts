import { useRef, useState, type RefObject } from "react";
import { useToast } from "@astryxdesign/core/Toast";
import { saveNote, saveNoteAsNew, type NoteDocument, type NoteExtension } from "../api";
import type { PendingAction } from "../components/AppDialogs";
import { getErrorMessage } from "../errors";
import type { MemoEditorHandle } from "../components/MemoEditor";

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
  editor: RefObject<MemoEditorHandle | null>;
  /** 新規メモや開いたメモを表示するときに、メモ画面へ切り替えます。 */
  onShowMemo: () => void;
  /**
   * 一覧からメモを実際に開いたときに、一覧の検索語と一緒に呼ばれます。
   * 検索欄へフォーカスを移した場合はtrueを返してください。
   */
  onOpenNote?: (note: NoteDocument, searchQuery?: string) => boolean | void;
}

/**
 * 編集中メモの状態（内容・ファイル名・未保存かどうか・保存中）と、
 * 保存・新規・開く・削除時の切り替えをまとめたフックです。
 * 未保存のまま切り替えようとしたときの確認待ち状態もここで持ちます。
 */
export function useMemoDocument({ editor, onShowMemo, onOpenNote }: MemoDocumentOptions) {
  const [placeholder, setPlaceholder] = useState<string>(memoPlaceholders[0]);
  const [memo, setMemo] = useState("");
  const [savedMemo, setSavedMemo] = useState("");
  const [filename, setFilename] = useState<string | null>(null);
  // ライブ表示するかどうかです。既存メモでは保存済みの拡張子と違う間は
  // 未保存として扱いますが、まだ保存されていない新規メモでは切り替え
  // 自体は未保存にせず、初回保存時の拡張子へ反映します。
  const [isMarkdown, setIsMarkdown] = useState(false);
  const [savedIsMarkdown, setSavedIsMarkdown] = useState(false);
  const isMarkdownRef = useRef(false);
  isMarkdownRef.current = isMarkdown;
  const [isSaving, setIsSaving] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const showToast = useToast();
  // 再描画を待たずに二重保存を防ぐため、保存中かどうかをrefでも持ちます。
  const isSavingRef = useRef(false);
  // メモを切り替えるたびに増やし、古い保存の完了が新しいメモの状態を上書きしないようにします。
  const documentGenerationRef = useRef(0);

  const isDirty = memo !== savedMemo || (filename !== null && isMarkdown !== savedIsMarkdown);

  /**
   * 保存処理を実行し、完了時にまだ同じメモを開いている場合だけ
   * ファイル名と保存済み内容を更新します。
   * 戻り値は「現在の内容がすべて保存済みか」です。
   */
  async function performSave(
    save: (content: string, filename: string | null, extension: NoteExtension) => Promise<string>,
    errorMessage: string,
  ): Promise<boolean> {
    if (isSavingRef.current) return false;

    const content = memo;
    const extension: NoteExtension = isMarkdown ? "md" : "txt";
    const generation = documentGenerationRef.current;
    isSavingRef.current = true;
    setIsSaving(true);

    try {
      const savedFilename = await save(content, filename, extension);
      if (documentGenerationRef.current !== generation) return false;
      const hasMoreChanges =
        (editor.current !== null && editor.current.getValue() !== content) ||
        isMarkdownRef.current !== (extension === "md");
      setFilename(savedFilename);
      setSavedMemo(content);
      setSavedIsMarkdown(extension === "md");
      return !hasMoreChanges;
    } catch (error) {
      showToast({
        type: "error",
        body: getErrorMessage(error, errorMessage),
        uniqueID: "save-error",
      });
      return false;
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  }

  /** 入力中の内容をRustコマンドへ渡して保存します。 */
  function saveMemo(): Promise<boolean> {
    return performSave(saveNote, "メモの保存に失敗");
  }

  /** 現在のメモを新しいファイルへ保存し、そのファイルを開いた状態にします。 */
  function saveMemoAsNew(): Promise<boolean> {
    if (filename === null) return saveMemo();
    return performSave(saveNoteAsNew, "新規保存失敗");
  }

  /**
   * 描画が終わってからエディタへフォーカスします。
   * 一覧画面から切り替えた直後はエディタがまだ生成されていないため、
   * 同期的にfocus()を呼んでも届きません。
   */
  function focusEditorSoon() {
    requestAnimationFrame(() => editor.current?.focus());
  }

  /** 保存済みメモを保護してから、空の新規メモへ切り替えます。 */
  function applyNewMemo() {
    documentGenerationRef.current += 1;
    setMemo("");
    setSavedMemo("");
    setFilename(null);
    setIsMarkdown(false);
    setSavedIsMarkdown(false);
    setPlaceholder(randomMemoPlaceholder());
    setPendingAction(null);
    onShowMemo();
    focusEditorSoon();
  }

  /** 未保存の変更があれば確認し、新規メモへ移ります。 */
  function requestNewMemo() {
    if (isSavingRef.current) return;
    if (isDirty) {
      setPendingAction({ type: "new" });
      return;
    }
    applyNewMemo();
  }

  /** メモ一覧から受け取った文書を、未保存確認の後で表示します。 */
  function requestOpenNote(note: NoteDocument, searchQuery?: string) {
    if (isSavingRef.current) return;
    if (isDirty) {
      setPendingAction({ type: "open", note, searchQuery });
      return;
    }
    applyOpenNote(note, searchQuery);
  }

  function applyOpenNote(note: NoteDocument, searchQuery?: string) {
    documentGenerationRef.current += 1;
    setMemo(note.content);
    setSavedMemo(note.content);
    setFilename(note.filename);
    const noteIsMarkdown = note.filename.toLowerCase().endsWith(".md");
    setIsMarkdown(noteIsMarkdown);
    setSavedIsMarkdown(noteIsMarkdown);
    setPendingAction(null);
    onShowMemo();
    const searchFocused = onOpenNote?.(note, searchQuery) === true;
    // 検索欄へフォーカスする引き継ぎ時は、そちらを優先します。
    if (!searchFocused) focusEditorSoon();
  }

  /** 開いているメモが一覧から削除されたら、空の新規メモに戻します。 */
  function handleNoteDeleted(deletedFilename: string) {
    if (filename !== deletedFilename) return;
    documentGenerationRef.current += 1;
    setMemo("");
    setFilename(null);
    setSavedMemo("");
    setIsMarkdown(false);
    setSavedIsMarkdown(false);
  }

  /**
   * ライブ表示と生テキスト表示を切り替えます。
   * 表示はすぐ変わり、拡張子の変換は次の保存時に反映されます。
   */
  function toggleMarkdown() {
    setIsMarkdown((current) => !current);
  }

  /** 未保存確認ダイアログで「破棄して進む」が選ばれたときの処理です。 */
  function confirmPendingAction() {
    if (isSavingRef.current) return;
    if (pendingAction?.type === "open")
      applyOpenNote(pendingAction.note, pendingAction.searchQuery);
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
    isMarkdown,
    toggleMarkdown,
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
