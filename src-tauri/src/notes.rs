mod search;
mod title;
mod visible_text;

use search::search_notes_in_directory;
use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Manager};
#[cfg(test)]
use title::markdown_plain_text;
use title::{is_numbered_copy, title_for_first_line};
#[cfg(test)]
use visible_text::markdown_visible_text;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSummary {
    filename: String,
    updated_at: u64,
}

/// スニペットの1区間です。一致部分かどうかをフロント側で色分けします。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnippetSegment {
    text: String,
    is_match: bool,
}

/// 全文検索の1件です。タイトル一致のときはスニペットを持ちません。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSearchResult {
    filename: String,
    updated_at: u64,
    snippet: Option<Vec<SnippetSegment>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDocument {
    filename: String,
    content: String,
}

/// アプリデータ領域からビルド種別に応じたメモ保存先を作成して返します。
fn notes_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let directory_name = if cfg!(debug_assertions) {
        "notes-dev"
    } else {
        "notes"
    };
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("アプリの保存先を取得できませんでした: {error}"))?
        .join(directory_name);

    fs::create_dir_all(&directory)
        .map_err(|error| format!("メモの保存先を作成できませんでした: {error}"))?;
    Ok(directory)
}

/// メモとして扱う拡張子（.txt / .md）かどうかを返します。
fn is_note_filename(filename: &str) -> bool {
    let lower = filename.to_ascii_lowercase();
    lower.ends_with(".txt") || lower.ends_with(".md")
}

/// 保存先の拡張子を検証します。フロントからは "txt" か "md" が渡ります。
fn validate_extension(extension: &str) -> Result<&str, String> {
    match extension {
        "txt" | "md" => Ok(extension),
        _ => Err("メモの拡張子が不正です。".to_owned()),
    }
}

/// Windowsの予約語ステム（CON等）かどうかを返します。
fn is_reserved_stem(stem: &str) -> bool {
    let lower = stem.to_ascii_lowercase();
    matches!(lower.as_str(), "con" | "nul" | "prn" | "aux")
        || (lower.len() == 4
            && (lower.starts_with("com") || lower.starts_with("lpt"))
            && lower.as_bytes()[3].is_ascii_digit()
            && lower.as_bytes()[3] != b'0')
}

/// メモ保存先の外へ出ないファイル名か検証します。
/// フロントからは一覧にある名前しか来ませんが、コマンド境界として
/// Windowsで使えない文字（: は代替データストリーム記法になります）や
/// 空ステム・予約語も弾きます。
fn validate_filename(filename: &str) -> Result<(), String> {
    let stem = filename
        .rsplit_once('.')
        .map(|(stem, _)| stem)
        .unwrap_or_default();
    if filename.is_empty()
        || filename == "."
        || filename == ".."
        || filename.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || filename.chars().any(|character| character.is_control())
        || !is_note_filename(filename)
        || stem.trim().is_empty()
        || is_reserved_stem(stem)
    {
        return Err("メモのファイル名が不正です。".to_owned());
    }

    Ok(())
}

/// メモをアトミックに保存します。方式は設定保存と共通です。
fn write_note_atomically(directory: &Path, filename: &str, note: &str) -> Result<(), String> {
    crate::atomic_write::write_atomically(directory, filename, note, "メモを保存できませんでした")
}

/// 空きがあるファイル名を番号付きで選び、新しいメモを既存ファイルへ上書きせず保存します。
/// ナンバリングは拡張子ごとに独立します（同名の .txt があっても .md はそのまま使えます）。
fn save_new_note(
    directory: &Path,
    title: &str,
    note: &str,
    extension: &str,
) -> Result<String, String> {
    let mut number = 0_u64;

    loop {
        let filename = if number == 0 {
            format!("{title}.{extension}")
        } else {
            format!("{title} ({number}).{extension}")
        };
        let path = directory.join(&filename);
        // 先に空ファイルで名前を確保し、既存メモを上書きしないようにします。
        let file = match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                number = number
                    .checked_add(1)
                    .ok_or_else(|| "メモのファイル名を決められませんでした。".to_owned())?;
                continue;
            }
            Err(error) => return Err(format!("メモを保存できませんでした: {error}")),
        };

        drop(file);
        if let Err(error) = write_note_atomically(directory, &filename, note) {
            let _ = fs::remove_file(&path);
            return Err(error);
        }

        return Ok(filename);
    }
}

/// リネーム先のファイル名を、既存ファイルと衝突しない番号付きで選びます。
/// 拡張子は指定されたものを使い、変換時も衝突すればナンバリングします。
fn available_rename_filename(
    directory: &Path,
    title: &str,
    current_filename: &str,
    extension: &str,
) -> Result<String, String> {
    let mut number = 0_u64;

    loop {
        let filename = if number == 0 {
            format!("{title}.{extension}")
        } else {
            format!("{title} ({number}).{extension}")
        };

        // 大文字小文字だけが違う場合は同じファイルとして、現在の名前を保ちます。
        if filename.to_lowercase() == current_filename.to_lowercase() {
            return Ok(current_filename.to_owned());
        }
        if !directory.join(&filename).exists() {
            return Ok(filename);
        }

        number = number
            .checked_add(1)
            .ok_or_else(|| "メモのファイル名を決められませんでした。".to_owned())?;
    }
}

#[tauri::command]
/// メモを保存し、現在のファイル名を返します。
/// 拡張子が現在のファイルと違う場合は、保存時に変換します。
pub fn save_note(
    app: AppHandle,
    note: String,
    current_filename: Option<String>,
    extension: String,
) -> Result<String, String> {
    let directory = notes_directory(&app)?;
    save_note_in_directory(&directory, &note, current_filename.as_deref(), &extension)
}

/// 指定ディレクトリへメモを保存します（テスト用に切り出した本体です）。
fn save_note_in_directory(
    directory: &Path,
    note: &str,
    current_filename: Option<&str>,
    extension: &str,
) -> Result<String, String> {
    let extension = validate_extension(extension)?;
    if let Some(filename) = current_filename {
        validate_filename(filename)?;
    }

    let first_line = note.split('\n').next().unwrap_or_default();
    let title = match current_filename {
        Some(filename) => {
            let current_title = Path::new(filename)
                .file_stem()
                .and_then(|stem| stem.to_str())
                .unwrap_or("メモ");
            let content_title = title_for_first_line(first_line, extension);

            if first_line.trim().is_empty() || is_numbered_copy(current_title, &content_title) {
                current_title.to_owned()
            } else {
                content_title
            }
        }
        None => title_for_first_line(first_line, extension),
    };

    let Some(current_filename) = current_filename else {
        return save_new_note(directory, &title, note, extension);
    };

    let filename = available_rename_filename(directory, &title, current_filename, extension)?;
    let next_path = directory.join(&filename);
    let current_path = directory.join(current_filename);
    if current_filename != filename {
        match fs::rename(&current_path, &next_path) {
            Ok(()) => {}
            // 編集中にファイルが外部で削除・リネームされていた場合は、
            // 本文の行き場をなくさないよう新規保存として扱います。
            // 同名ファイルが既にあればナンバリングで避けます。
            Err(error) if error.kind() == ErrorKind::NotFound => {
                return save_new_note(directory, &title, note, extension);
            }
            Err(error) => {
                return Err(format!("メモの名前を変更できませんでした: {error}"));
            }
        }
        if let Err(error) = write_note_atomically(directory, &filename, note) {
            // 書き込みに失敗しても元の内容は残っているので、名前だけ戻します。
            let _ = fs::rename(&next_path, &current_path);
            return Err(error);
        }
    } else {
        write_note_atomically(directory, &filename, note)?;
    }

    Ok(filename)
}

#[tauri::command]
/// 現在のメモを別のファイルとして保存し、保存したファイル名を返します。
pub fn save_note_as_new(
    app: AppHandle,
    note: String,
    current_filename: Option<String>,
    extension: String,
) -> Result<String, String> {
    let extension = validate_extension(&extension)?;
    if let Some(filename) = &current_filename {
        validate_filename(filename)?;
    }

    let directory = notes_directory(&app)?;
    save_note_as_new_in_directory(&directory, &note, current_filename.as_deref(), extension)
}

/// 指定ディレクトリへ新しいファイルとして保存します（テスト用に切り出した本体です）。
fn save_note_as_new_in_directory(
    directory: &Path,
    note: &str,
    current_filename: Option<&str>,
    extension: &str,
) -> Result<String, String> {
    let first_line = note.split('\n').next().unwrap_or_default();
    let title = match current_filename {
        Some(filename) if first_line.trim().is_empty() => Path::new(filename)
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or("メモ")
            .to_owned(),
        _ => title_for_first_line(first_line, extension),
    };
    save_new_note(directory, &title, note, extension)
}

/// 走査で見つけたメモファイル1件です。
struct NoteEntry {
    filename: String,
    path: PathBuf,
    updated_at: u64,
}

/// ディレクトリ内のメモファイルを、更新日時の新しい順で返します。
/// 一覧と検索で共通に使います。ディレクトリ自体が読めない場合は
/// エラーにしますが、走査中に消えた・読めないエントリはその1件だけ
/// 除外し、残りの一覧・検索は続けます（エラー方針は両経路で共通です）。
fn scan_note_entries(directory: &Path) -> Result<Vec<NoteEntry>, String> {
    let entries = fs::read_dir(directory)
        .map_err(|error| format!("メモ一覧を読み込めませんでした: {error}"))?;
    let mut notes = Vec::new();

    for entry in entries {
        let Ok(entry) = entry else {
            continue;
        };
        if !entry.file_type().is_ok_and(|file_type| file_type.is_file()) {
            continue;
        }

        let filename = entry.file_name().to_string_lossy().into_owned();
        if !is_note_filename(&filename) {
            continue;
        }

        let updated_at = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis().min(u64::MAX as u128) as u64)
            .unwrap_or_default();
        notes.push(NoteEntry {
            filename,
            path: entry.path(),
            updated_at,
        });
    }

    notes.sort_by_key(|note| std::cmp::Reverse(note.updated_at));
    Ok(notes)
}

/// 指定ディレクトリのメモ一覧を、更新日時の新しい順で返します。
fn list_notes_in_directory(directory: &Path) -> Result<Vec<NoteSummary>, String> {
    Ok(scan_note_entries(directory)?
        .into_iter()
        .map(|entry| NoteSummary {
            filename: entry.filename,
            updated_at: entry.updated_at,
        })
        .collect())
}

#[tauri::command]
/// 更新日時の新しい順でメモの一覧を返します。
pub fn list_notes(app: AppHandle) -> Result<Vec<NoteSummary>, String> {
    list_notes_in_directory(&notes_directory(&app)?)
}

#[tauri::command]
/// タイトルと本文を部分一致検索し、一致したメモを返します。
/// 全ファイルの読み込みでメインスレッドを塞がないよう、別スレッドで実行します。
pub async fn search_notes(app: AppHandle, query: String) -> Result<Vec<NoteSearchResult>, String> {
    let directory = notes_directory(&app)?;
    tauri::async_runtime::spawn_blocking(move || search_notes_in_directory(&directory, &query))
        .await
        .map_err(|error| format!("メモを検索できませんでした: {error}"))?
}

/// 指定ディレクトリから、指定したファイル名のメモを読み込みます。
fn open_note_in_directory(directory: &Path, filename: String) -> Result<NoteDocument, String> {
    validate_filename(&filename)?;
    let content = fs::read_to_string(directory.join(&filename))
        .map_err(|error| format!("メモを読み込めませんでした: {error}"))?;
    Ok(NoteDocument { filename, content })
}

#[tauri::command]
/// 指定したファイル名のメモを読み込みます。
pub fn open_note(app: AppHandle, filename: String) -> Result<NoteDocument, String> {
    open_note_in_directory(&notes_directory(&app)?, filename)
}

/// 指定ディレクトリから、指定したファイル名のメモを削除します。
fn delete_note_in_directory(directory: &Path, filename: &str) -> Result<(), String> {
    validate_filename(filename)?;
    fs::remove_file(directory.join(filename))
        .map_err(|error| format!("メモを削除できませんでした: {error}"))
}

#[tauri::command]
/// 指定したファイル名のメモを削除します。
pub fn delete_note(app: AppHandle, filename: String) -> Result<(), String> {
    delete_note_in_directory(&notes_directory(&app)?, &filename)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_directory(name: &str) -> PathBuf {
        // 同じ名前のテストが並列実行されても衝突しないよう、呼び出しごとに
        // 連番を付けて一意なディレクトリにします。
        static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let sequence = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let directory = std::env::temp_dir().join(format!(
            "mayo-notes-test-{}-{name}-{sequence}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[test]
    fn atomic_write_replaces_content_without_leaving_temporary_file() {
        let directory = test_directory("atomic-replace");
        fs::write(directory.join("買い物.txt"), "古い内容").unwrap();

        write_note_atomically(&directory, "買い物.txt", "新しい内容").unwrap();

        assert_eq!(
            fs::read_to_string(directory.join("買い物.txt")).unwrap(),
            "新しい内容"
        );
        let remaining: Vec<_> = fs::read_dir(&directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(remaining.len(), 1);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn atomic_write_failure_keeps_existing_file_and_cleans_up() {
        let directory = test_directory("atomic-failure");
        // 置き換え先をフォルダにして、renameを失敗させます。
        fs::create_dir(directory.join("買い物.txt")).unwrap();

        let result = write_note_atomically(&directory, "買い物.txt", "新しい内容");

        assert!(result.is_err());
        assert!(directory.join("買い物.txt").is_dir());
        let remaining: Vec<_> = fs::read_dir(&directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(remaining.len(), 1);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn save_new_note_uses_numbered_name_and_writes_content() {
        let directory = test_directory("save-new");
        fs::write(directory.join("買い物.txt"), "既存").unwrap();

        let filename = save_new_note(&directory, "買い物", "本文", "txt").unwrap();

        assert_eq!(filename, "買い物 (1).txt");
        assert_eq!(
            fs::read_to_string(directory.join(&filename)).unwrap(),
            "本文"
        );
        assert_eq!(
            fs::read_to_string(directory.join("買い物.txt")).unwrap(),
            "既存"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn rename_filename_uses_title_when_free() {
        let directory = test_directory("free");

        let filename = available_rename_filename(&directory, "買い物", "旅行.txt", "txt").unwrap();

        assert_eq!(filename, "買い物.txt");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn rename_filename_uses_number_when_title_is_taken() {
        let directory = test_directory("taken");
        fs::write(directory.join("買い物.txt"), "").unwrap();
        fs::write(directory.join("買い物 (1).txt"), "").unwrap();

        let filename = available_rename_filename(&directory, "買い物", "旅行.txt", "txt").unwrap();

        assert_eq!(filename, "買い物 (2).txt");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn rename_filename_keeps_current_name_when_unchanged() {
        let directory = test_directory("unchanged");
        fs::write(directory.join("買い物 (1).txt"), "").unwrap();

        let filename =
            available_rename_filename(&directory, "買い物 (1)", "買い物 (1).txt", "txt").unwrap();

        assert_eq!(filename, "買い物 (1).txt");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn rename_filename_keeps_current_name_for_case_only_change() {
        let directory = test_directory("case-only");
        fs::write(directory.join("Foo.txt"), "").unwrap();

        let filename = available_rename_filename(&directory, "foo", "Foo.txt", "txt").unwrap();

        assert_eq!(filename, "Foo.txt");
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn scan_note_entries_skips_non_notes_and_directories() {
        let directory = test_directory("scan-entries");
        fs::write(directory.join("メモ.txt"), "本文").unwrap();
        fs::write(directory.join("画像.png"), "本文").unwrap();
        fs::create_dir(directory.join("フォルダ.txt")).unwrap();

        // 一覧と検索はこの走査を共有するため、対象の判定も揃います。
        let entries = scan_note_entries(&directory).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].filename, "メモ.txt");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn list_notes_returns_summaries_newest_first() {
        let directory = test_directory("list-notes");
        fs::write(directory.join("古い.txt"), "本文").unwrap();
        fs::write(directory.join("新しい.md"), "本文").unwrap();
        fs::write(directory.join("対象外.csv"), "本文").unwrap();
        // 更新日時を明示して、並び順を決定的にします。
        let old_time = UNIX_EPOCH + std::time::Duration::from_millis(1_000);
        let new_time = UNIX_EPOCH + std::time::Duration::from_millis(2_000);
        fs::File::options()
            .write(true)
            .open(directory.join("古い.txt"))
            .unwrap()
            .set_modified(old_time)
            .unwrap();
        fs::File::options()
            .write(true)
            .open(directory.join("新しい.md"))
            .unwrap()
            .set_modified(new_time)
            .unwrap();

        let notes = list_notes_in_directory(&directory).unwrap();
        let filenames: Vec<&str> = notes.iter().map(|note| note.filename.as_str()).collect();
        assert_eq!(filenames, vec!["新しい.md", "古い.txt"]);
        assert_eq!(notes[0].updated_at, 2_000);
        assert_eq!(notes[1].updated_at, 1_000);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn list_notes_errors_when_directory_is_missing() {
        let directory = test_directory("list-missing");
        fs::remove_dir_all(&directory).unwrap();
        assert!(list_notes_in_directory(&directory).is_err());
    }

    #[test]
    fn open_and_delete_note_in_directory() {
        let directory = test_directory("open-delete");
        fs::write(directory.join("メモ.txt"), "本文").unwrap();

        let document = open_note_in_directory(&directory, "メモ.txt".to_owned()).unwrap();
        assert_eq!(document.filename, "メモ.txt");
        assert_eq!(document.content, "本文");

        delete_note_in_directory(&directory, "メモ.txt").unwrap();
        assert!(!directory.join("メモ.txt").exists());
        // 消えた後の読み込み・削除はエラーになります。
        assert!(open_note_in_directory(&directory, "メモ.txt".to_owned()).is_err());
        assert!(delete_note_in_directory(&directory, "メモ.txt").is_err());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn open_and_delete_reject_invalid_filenames() {
        let directory = test_directory("open-delete-invalid");
        // ディレクトリの外を指す名前や予約語は、ファイルに触れる前に弾きます。
        assert!(open_note_in_directory(&directory, "../メモ.txt".to_owned()).is_err());
        assert!(delete_note_in_directory(&directory, "../メモ.txt").is_err());
        assert!(delete_note_in_directory(&directory, "CON.txt").is_err());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn search_matches_title_and_body_with_and_terms() {
        let directory = test_directory("search-and");
        fs::write(directory.join("買い物.txt"), "牛乳を2本買う\n卵も買う").unwrap();
        fs::write(directory.join("日記.txt"), "牛乳を飲んだ").unwrap();

        // 半角・全角スペースどちらの区切りでもAND検索になります。
        let results = search_notes_in_directory(&directory, "買い物　卵").unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].filename, "買い物.txt");
        // タイトルに一致する語があるため、スニペットは付きません。
        assert!(results[0].snippet.is_none());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn search_title_only_match_does_not_read_body() {
        let directory = test_directory("search-title-only");
        // 本文がUTF-8として読めなくても、全ての検索語がタイトルに一致すれば
        // 本文を読まずに結果へ含めます。
        fs::write(directory.join("買い物.txt"), [0xff, 0xfe]).unwrap();

        let results = search_notes_in_directory(&directory, "買い物").unwrap();
        assert_eq!(results.len(), 1);
        assert!(results[0].snippet.is_none());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn search_is_case_insensitive_in_title_and_body() {
        let directory = test_directory("search-case");
        fs::write(directory.join("memo.txt"), "Hello Mayo").unwrap();

        let results = search_notes_in_directory(&directory, "HELLO").unwrap();
        assert_eq!(results.len(), 1);
        let snippet = results[0].snippet.as_ref().unwrap();
        let highlighted: Vec<&str> = snippet
            .iter()
            .filter(|segment| segment.is_match)
            .map(|segment| segment.text.as_str())
            .collect();
        assert_eq!(highlighted, vec!["Hello"]);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn search_snippet_highlights_first_matching_line() {
        let directory = test_directory("search-snippet");
        fs::write(
            directory.join("メモ.txt"),
            "関係ない行\n今日は牛乳を2本買う予定\n牛乳は明日",
        )
        .unwrap();

        let results = search_notes_in_directory(&directory, "牛乳").unwrap();
        assert_eq!(results.len(), 1);
        let snippet = results[0].snippet.as_ref().unwrap();
        let text: String = snippet
            .iter()
            .map(|segment| segment.text.as_str())
            .collect();
        assert_eq!(text, "今日は牛乳を2本買う予定");
        let highlighted: Vec<&str> = snippet
            .iter()
            .filter(|segment| segment.is_match)
            .map(|segment| segment.text.as_str())
            .collect();
        assert_eq!(highlighted, vec!["牛乳"]);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn search_snippet_cuts_long_lines_around_match() {
        let directory = test_directory("search-cut");
        let line = format!("{}牛乳{}", "あ".repeat(50), "い".repeat(50));
        fs::write(directory.join("長いメモ.txt"), line).unwrap();

        let results = search_notes_in_directory(&directory, "牛乳").unwrap();
        let snippet = results[0].snippet.as_ref().unwrap();
        let text: String = snippet
            .iter()
            .map(|segment| segment.text.as_str())
            .collect();
        assert_eq!(
            text,
            format!("…{}牛乳{}…", "あ".repeat(15), "い".repeat(15))
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn save_new_note_numbers_per_extension() {
        let directory = test_directory("save-new-md");
        fs::write(directory.join("買い物.txt"), "既存").unwrap();

        // 同名の .txt があっても .md は番号なしで使えます。
        let filename = save_new_note(&directory, "買い物", "本文", "md").unwrap();
        assert_eq!(filename, "買い物.md");

        // .md 同士が衝突したらナンバリングします。
        let filename = save_new_note(&directory, "買い物", "本文2", "md").unwrap();
        assert_eq!(filename, "買い物 (1).md");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn save_note_converts_extension_and_keeps_content() {
        let directory = test_directory("convert-ext");
        fs::write(directory.join("買い物.txt"), "買い物\n牛乳").unwrap();

        let filename =
            save_note_in_directory(&directory, "買い物\n牛乳と卵", Some("買い物.txt"), "md")
                .unwrap();

        assert_eq!(filename, "買い物.md");
        assert!(!directory.join("買い物.txt").exists());
        assert_eq!(
            fs::read_to_string(directory.join("買い物.md")).unwrap(),
            "買い物\n牛乳と卵"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn save_note_conversion_numbers_when_target_exists() {
        let directory = test_directory("convert-ext-taken");
        fs::write(directory.join("買い物.txt"), "買い物\n牛乳").unwrap();
        fs::write(directory.join("買い物.md"), "別のメモ").unwrap();

        let filename =
            save_note_in_directory(&directory, "買い物\n牛乳", Some("買い物.txt"), "md").unwrap();

        assert_eq!(filename, "買い物 (1).md");
        assert_eq!(
            fs::read_to_string(directory.join("買い物.md")).unwrap(),
            "別のメモ"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn save_note_keeps_md_extension_on_rename() {
        let directory = test_directory("rename-md");
        fs::write(directory.join("買い物.md"), "買い物\n牛乳").unwrap();

        let filename =
            save_note_in_directory(&directory, "旅行\n切符", Some("買い物.md"), "md").unwrap();

        assert_eq!(filename, "旅行.md");
        assert!(!directory.join("買い物.md").exists());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn search_includes_md_notes() {
        let directory = test_directory("search-md");
        fs::write(directory.join("買い物.md"), "# 買い物\n牛乳を買う").unwrap();
        fs::write(directory.join("日記.txt"), "牛乳は飲んだ").unwrap();
        fs::write(directory.join("無関係.csv"), "牛乳").unwrap();

        let results = search_notes_in_directory(&directory, "牛乳").unwrap();
        let mut filenames: Vec<&str> = results.iter().map(|r| r.filename.as_str()).collect();
        filenames.sort();
        assert_eq!(filenames, vec!["日記.txt", "買い物.md"]);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn validate_filename_accepts_md_and_rejects_others() {
        assert!(validate_filename("メモ.md").is_ok());
        assert!(validate_filename("メモ.MD").is_ok());
        assert!(validate_filename("メモ.txt").is_ok());
        assert!(validate_filename("メモ.csv").is_err());
        assert!(validate_filename("../メモ.md").is_err());
        // Windowsで使えない文字・空ステム・予約語は弾きます。
        assert!(validate_filename("メモ:stream.txt").is_err());
        assert!(validate_filename("メモ\u{0007}.txt").is_err());
        assert!(validate_filename(".txt").is_err());
        assert!(validate_filename(" .txt").is_err());
        assert!(validate_filename("CON.txt").is_err());
        assert!(validate_filename("com1.md").is_err());
        assert!(validate_filename("console.txt").is_ok());
        assert!(validate_extension("md").is_ok());
        assert!(validate_extension("exe").is_err());
    }

    #[test]
    fn save_note_falls_back_to_new_when_current_file_is_gone() {
        // 編集中に外部で削除された状態から、タイトル変更を伴う保存をします。
        let directory = test_directory("save-missing-current");
        let filename =
            save_note_in_directory(&directory, "新しい題\n本文", Some("旅行.txt"), "txt").unwrap();
        assert_eq!(filename, "新しい題.txt");
        assert_eq!(
            fs::read_to_string(directory.join(&filename)).unwrap(),
            "新しい題\n本文"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn save_note_fallback_numbers_when_title_is_taken() {
        // 外部削除後に同名ファイルがある場合は上書きせず番号を付けます。
        let directory = test_directory("save-missing-taken");
        fs::write(directory.join("新しい題.txt"), "既存").unwrap();
        let filename =
            save_note_in_directory(&directory, "新しい題\n本文", Some("旅行.txt"), "txt").unwrap();
        assert_eq!(filename, "新しい題 (1).txt");
        assert_eq!(
            fs::read_to_string(directory.join("新しい題.txt")).unwrap(),
            "既存"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn markdown_title_uses_plain_text() {
        // 見出し・チェックボックス・太字・コード・リンクの記号を除きます。
        assert_eq!(markdown_plain_text("# タイトル"), "タイトル");
        assert_eq!(
            markdown_plain_text("### **太字**な見出し ##"),
            "太字な見出し"
        );
        assert_eq!(markdown_plain_text("- [ ] 買い物"), "買い物");
        assert_eq!(markdown_plain_text("1. 手順"), "手順");
        assert_eq!(
            markdown_plain_text("**太字**と`code`と[文字](https://example.com)"),
            "太字とcodeと文字"
        );
        // 引用と親のない深い字下げは対象記法外のため、そのまま残します。
        assert_eq!(markdown_plain_text("> - [] 買い物"), "> - [] 買い物");
        assert_eq!(markdown_plain_text("    - 買い物"), "- 買い物");
        // 成立していない記号はそのまま残します。
        assert_eq!(markdown_plain_text("#タイトル"), "#タイトル");
        assert_eq!(markdown_plain_text("-項目"), "-項目");
        assert_eq!(markdown_plain_text("**閉じていない"), "**閉じていない");
        // 区切り線・10桁以上の番号・フェンス開始行もそのまま残します。
        assert_eq!(markdown_plain_text("- - -"), "- - -");
        assert_eq!(markdown_plain_text("1234567890. 項目"), "1234567890. 項目");
        assert_eq!(markdown_plain_text("123456789. 項目"), "項目");
        assert_eq!(markdown_plain_text("```"), "```");
        // 表示と揃えるケースです。* / + は対象記法外、- [] とタブ区切りは
        // チェックボックス・リストとして除き、画像とコード内はそのままです。
        assert_eq!(markdown_plain_text("* 買い物"), "* 買い物");
        assert_eq!(markdown_plain_text("+ 買い物"), "+ 買い物");
        assert_eq!(markdown_plain_text("- [] 買い物"), "買い物");
        assert_eq!(markdown_plain_text("-\t買い物"), "買い物");
        assert_eq!(markdown_plain_text("1.\t手順"), "手順");
        assert_eq!(markdown_plain_text("![画像](url)"), "![画像](url)");
        assert_eq!(markdown_plain_text("`**太字**`"), "**太字**");
        assert_eq!(markdown_plain_text("- # 見出し"), "見出し");
        assert_eq!(markdown_plain_text("# C#"), "C#");
    }

    #[test]
    fn save_md_note_names_file_from_plain_title() {
        let directory = test_directory("md-plain-title");

        // 新規保存では見出し記号を除いた名前になります。
        let filename = save_note_in_directory(&directory, "# タイトル\n本文", None, "md").unwrap();
        assert_eq!(filename, "タイトル.md");

        // .txtでは従来通り記号を含んだ名前のままです。
        let filename = save_note_in_directory(&directory, "# タイトル\n本文", None, "txt").unwrap();
        assert_eq!(filename, "# タイトル.txt");

        // 拡張子切替の保存でも平文の名前へ寄ります。
        fs::write(directory.join("# 旅行.txt"), "# 旅行\n切符").unwrap();
        let filename =
            save_note_in_directory(&directory, "# 旅行\n切符", Some("# 旅行.txt"), "md").unwrap();
        assert_eq!(filename, "旅行.md");

        // 新規保存（save as new）でも同じです。
        let filename =
            save_note_as_new_in_directory(&directory, "- [ ] 買い物\n牛乳", None, "md").unwrap();
        assert_eq!(filename, "買い物.md");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn search_md_ignores_hidden_markers() {
        let directory = test_directory("search-md-hidden");
        fs::write(
            directory.join("買い物.md"),
            "# 買い物\n- 牛乳\n- [ ] 卵\n1. 手順1\n**太字**と[文字](https://example.com)",
        )
        .unwrap();
        fs::write(directory.join("日記.txt"), "# 日記").unwrap();

        // 隠れた記号だけの一致は.mdではヒットしません（.txtは従来通り）。
        let results = search_notes_in_directory(&directory, "#").unwrap();
        let filenames: Vec<&str> = results.iter().map(|r| r.filename.as_str()).collect();
        assert_eq!(filenames, vec!["日記.txt"]);
        assert!(
            search_notes_in_directory(&directory, "**")
                .unwrap()
                .is_empty()
        );
        assert!(
            search_notes_in_directory(&directory, "example.com")
                .unwrap()
                .is_empty()
        );
        // 番号リストの番号も構造として対象外で、本文中の数字だけがヒットします。
        let results = search_notes_in_directory(&directory, "1").unwrap();
        assert_eq!(results.len(), 1);
        let snippet = results[0].snippet.as_ref().unwrap();
        let text: String = snippet
            .iter()
            .map(|segment| segment.text.as_str())
            .collect();
        assert_eq!(text, "手順1");
        // 表示されている文字は従来通りヒットし、スニペットも表示文字だけになります。
        let results = search_notes_in_directory(&directory, "太字").unwrap();
        assert_eq!(results.len(), 1);
        let snippet = results[0].snippet.as_ref().unwrap();
        let text: String = snippet
            .iter()
            .map(|segment| segment.text.as_str())
            .collect();
        assert_eq!(text, "太字と文字");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn markdown_visible_text_keeps_unsupported_list_forms_raw() {
        // 引用内リストは生テキストのままです。
        assert_eq!(markdown_visible_text("> - [] 項目"), "> - [] 項目");
        assert_eq!(markdown_visible_text("> - 項目"), "> - 項目");
        assert_eq!(markdown_visible_text("> 1. 項目"), "> 1. 項目");
        // 親のない深い字下げはコードブロックとして生テキストのままです。
        assert_eq!(markdown_visible_text("    - 項目"), "    - 項目");
        assert_eq!(markdown_visible_text("\t- 項目"), "\t- 項目");
        // 段落直後の番号リストは、1から始まる場合だけ記号を除きます。
        assert_eq!(
            markdown_visible_text("文章\n2. 項目\n3. 次"),
            "文章\n2. 項目\n3. 次"
        );
        assert_eq!(markdown_visible_text("文章\n1. 項目"), "文章\n項目");
        // 親文脈のある入れ子は、空行を挟んでも従来通りです。
        assert_eq!(markdown_visible_text("- 親\n    - 子"), "親\n子");
        assert_eq!(markdown_visible_text("- 親\n\n    - 子"), "親\n\n子");
        // フェンス／HTMLブロック内のリストは生テキストのままです。
        assert_eq!(
            markdown_visible_text("```\n1. a\n3. b\n```"),
            "```\n1. a\n3. b\n```"
        );
        assert_eq!(
            markdown_visible_text("<div>\n- 項目\n</div>"),
            "<div>\n- 項目\n</div>"
        );
        // 段を飛ばした字下げ・箇条書き直後の番号・10桁・区切り線も生テキストです。
        assert_eq!(
            markdown_visible_text("- 親\n        - 子"),
            "親\n        - 子"
        );
        assert_eq!(markdown_visible_text("- 項目\n2. 次"), "項目\n2. 次");
        assert_eq!(
            markdown_visible_text("- 親\n通常行\n    - 子"),
            "親\n通常行\n子"
        );
        assert_eq!(
            markdown_visible_text("1234567890. 項目"),
            "1234567890. 項目"
        );
        assert_eq!(markdown_visible_text("- - -"), "- - -");
    }

    #[test]
    fn search_is_case_insensitive_and_empty_query_matches_nothing() {
        let directory = test_directory("search-case");
        fs::write(directory.join("memo.txt"), "Hello World").unwrap();

        assert_eq!(
            search_notes_in_directory(&directory, "hello")
                .unwrap()
                .len(),
            1
        );
        assert!(
            search_notes_in_directory(&directory, "  ")
                .unwrap()
                .is_empty()
        );
        assert!(
            search_notes_in_directory(&directory, "不在")
                .unwrap()
                .is_empty()
        );
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn search_does_not_match_part_of_a_lowercase_expansion() {
        // İ（U+0130）は小文字化すると i＋結合ドットになります。
        // その一部だけの検索語では当たらず、İ 自体では当たります。
        // メモ内検索（正規表現の iu）と同じ扱いに揃えるための確認です。
        let directory = test_directory("search-lowercase-expansion");
        fs::write(directory.join("memo.txt"), "aİb").unwrap();

        for query in ["i", "\u{307}", "ai", "ib"] {
            assert!(
                search_notes_in_directory(&directory, query)
                    .unwrap()
                    .is_empty(),
                "query {query:?} should not match"
            );
        }
        let results = search_notes_in_directory(&directory, "İ").unwrap();
        assert_eq!(results.len(), 1);
        let snippet = results[0].snippet.as_ref().unwrap();
        let highlighted: Vec<&str> = snippet
            .iter()
            .filter(|segment| segment.is_match)
            .map(|segment| segment.text.as_str())
            .collect();
        assert_eq!(highlighted, vec!["İ"]);
        // 境界に揃わない一致の後ろにある通常の一致は拾います。
        fs::write(directory.join("memo.txt"), "İ i").unwrap();
        assert_eq!(search_notes_in_directory(&directory, "i").unwrap().len(), 1);
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn markdown_visible_text_matches_shared_fixtures() {
        // メモ内検索（TS側）と共有する契約フィクスチャです。
        // 同じファイルを src/components/markdownElements.test.ts でも読みます。
        let fixtures: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../fixtures/markdown-visible-text.json"))
                .unwrap();
        let mut mismatches = Vec::new();
        for fixture in fixtures {
            let input = fixture["input"].as_str().unwrap();
            let visible = fixture["visible"].as_str().unwrap();
            let actual = markdown_visible_text(input);
            if actual != visible {
                mismatches.push(format!(
                    "input: {input:?} expected: {visible:?} actual: {actual:?}"
                ));
            }
        }
        assert!(mismatches.is_empty(), "{}", mismatches.join("\n"));
    }
}
