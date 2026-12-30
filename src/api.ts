import { invoke } from "@tauri-apps/api/core";

/** Rust側の `NoteDocument` に対応する、開いたメモの内容です。 */
export interface NoteDocument {
  filename: string;
  content: string;
}

/** Rust側の `NoteSummary` に対応する、メモ一覧の1件です。 */
export interface NoteSummary {
  filename: string;
  updatedAt: number;
}

/** スニペットの1区間です。一致部分はハイライト表示します。 */
export interface SnippetSegment {
  text: string;
  isMatch: boolean;
}

/** 全文検索の1件です。タイトル一致のときはスニペットを持ちません。 */
export interface NoteSearchResult extends NoteSummary {
  snippet: SnippetSegment[] | null;
}

export type ThemeMode = "light" | "dark";

/** メモの拡張子です。.mdのときだけMarkdownをライブ表示します。 */
export type NoteExtension = "txt" | "md";

/**
 * 未保存の変更がある状態で別のメモへ移ろうとしたときの、確認待ちの操作です。
 * ダイアログ表示と文書状態の両方から使うため、ここに置きます。
 */
export type PendingAction =
  { type: "open"; note: NoteDocument; searchQuery?: string } | { type: "new" };

/** メモを保存し、保存後のファイル名を返します。拡張子が変わる場合は変換も行います。 */
export function saveNote(
  note: string,
  currentFilename: string | null,
  extension: NoteExtension,
): Promise<string> {
  return invoke<string>("save_note", { note, currentFilename, extension });
}

/** メモを新しいファイルとして保存し、保存したファイル名を返します。 */
export function saveNoteAsNew(
  note: string,
  currentFilename: string | null,
  extension: NoteExtension,
): Promise<string> {
  return invoke<string>("save_note_as_new", { note, currentFilename, extension });
}

/** 更新日時の新しい順でメモ一覧を返します。 */
export function listNotes(): Promise<NoteSummary[]> {
  return invoke<NoteSummary[]>("list_notes");
}

/** タイトルと本文を部分一致検索し、一致したメモを返します。 */
export function searchNotes(query: string): Promise<NoteSearchResult[]> {
  return invoke<NoteSearchResult[]>("search_notes", { query });
}

/** 指定したファイル名のメモを読み込みます。 */
export function openNote(filename: string): Promise<NoteDocument> {
  return invoke<NoteDocument>("open_note", { filename });
}

/** 指定したファイル名のメモを削除します。 */
export function deleteNote(filename: string): Promise<void> {
  return invoke("delete_note", { filename });
}

/** 保存されているテーマモードを返します。 */
export function loadThemeMode(): Promise<ThemeMode> {
  return invoke<ThemeMode>("load_theme_mode");
}

/** テーマモードを保存します。 */
export function saveThemeMode(mode: ThemeMode): Promise<void> {
  return invoke("save_theme_mode", { mode });
}

/** 保存されているメモ本文の文字倍率（%）を返します。 */
export function loadMemoFontScale(): Promise<number> {
  return invoke<number>("load_memo_font_scale");
}

/** メモ本文の文字倍率（%）を保存します。 */
export function saveMemoFontScale(scale: number): Promise<void> {
  return invoke("save_memo_font_scale", { scale });
}

/** 起動引数に `--debug-update` が含まれているかを返します。 */
export function isDebugUpdateRequested(): Promise<boolean> {
  return invoke<boolean>("debug_update_requested");
}

/** ショートカット登録に失敗していた場合は、その理由を返します。 */
export function loadShortcutRegistrationError(): Promise<string | null> {
  return invoke<string | null>("shortcut_registration_error");
}

/** アプリを終了します。 */
export function exitApp(): Promise<void> {
  return invoke("exit_app");
}
