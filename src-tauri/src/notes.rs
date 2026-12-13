use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSummary {
    filename: String,
    updated_at: u64,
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

/// メモ保存先の外へ出ない `.txt` ファイル名か検証します。
fn validate_filename(filename: &str) -> Result<(), String> {
    if filename.is_empty()
        || filename == "."
        || filename == ".."
        || filename.contains(['/', '\\'])
        || !filename.to_ascii_lowercase().ends_with(".txt")
    {
        return Err("メモのファイル名が不正です。".to_owned());
    }

    Ok(())
}

/// 空の先頭行に使う、衝突しにくい時刻ベースのタイトルを作成します。
fn timestamp_title() -> String {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    format!("メモ-{timestamp}")
}

/// 先頭行を旧Mayoと同じ禁止文字・予約語・長さの規則でタイトルにします。
fn title_from_first_line(first_line: &str) -> String {
    let mut title: String = first_line
        .chars()
        .filter(|character| {
            !matches!(
                character,
                '\n' | '\r' | '\t' | '/' | '?' | '<' | '>' | '\\' | ':' | '*' | '|' | '"'
            )
        })
        .collect();
    title = title.trim_end_matches(['.', ' ']).to_owned();

    if title.trim().is_empty() {
        return timestamp_title();
    }

    let reserved_name = title.to_ascii_lowercase();
    let is_reserved = matches!(reserved_name.as_str(), "con" | "nul" | "prn" | "aux")
        || (reserved_name.len() == 4
            && (reserved_name.starts_with("com") || reserved_name.starts_with("lpt"))
            && reserved_name.as_bytes()[3].is_ascii_digit()
            && reserved_name.as_bytes()[3] != b'0');
    if is_reserved {
        title.push('_');
    }

    if title.encode_utf16().count() > 20 {
        let mut shortened = String::new();
        let mut code_units = 0;
        for character in title.chars() {
            let character_length = character.len_utf16();
            if code_units + character_length > 19 {
                break;
            }
            shortened.push(character);
            code_units += character_length;
        }
        shortened.push('…');
        title = shortened;
    }

    title
}

/// 本文タイトルに連番を付けた既存ファイル名かを判定します。
fn is_numbered_copy(filename_stem: &str, title: &str) -> bool {
    let Some(number) = filename_stem
        .strip_prefix(title)
        .and_then(|suffix| suffix.strip_prefix(" ("))
        .and_then(|suffix| suffix.strip_suffix(')'))
    else {
        return false;
    };

    !number.is_empty()
        && number.chars().all(|character| character.is_ascii_digit())
        && number.parse::<u64>().is_ok_and(|number| number > 0)
}

/// 一時ファイルへ書いてから置き換えることで、書き込み中に落ちても
/// 既存ファイルが途中で切れた状態にならないようにします。
fn write_note_atomically(directory: &Path, filename: &str, note: &str) -> Result<(), String> {
    let target_path = directory.join(filename);
    let mut attempt = 0_u64;

    let (temporary_path, mut temporary_file) = loop {
        // 一覧に出ないよう `.txt` 以外の名前を使います。
        let temporary_path =
            directory.join(format!(".mayo-save-{}-{attempt}.tmp", std::process::id()));
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary_path)
        {
            Ok(file) => break (temporary_path, file),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                attempt = attempt
                    .checked_add(1)
                    .ok_or_else(|| "メモを保存できませんでした。".to_owned())?;
            }
            Err(error) => return Err(format!("メモを保存できませんでした: {error}")),
        }
    };

    let write_result = temporary_file
        .write_all(note.as_bytes())
        .and_then(|()| temporary_file.sync_all());
    drop(temporary_file);
    if let Err(error) = write_result {
        let _ = fs::remove_file(&temporary_path);
        return Err(format!("メモを保存できませんでした: {error}"));
    }

    if let Err(error) = fs::rename(&temporary_path, &target_path) {
        let _ = fs::remove_file(&temporary_path);
        return Err(format!("メモを保存できませんでした: {error}"));
    }

    Ok(())
}

/// 空きがある `.txt` 名を番号付きで選び、新しいメモを既存ファイルへ上書きせず保存します。
fn save_new_note(directory: &Path, title: &str, note: &str) -> Result<String, String> {
    let mut number = 0_u64;

    loop {
        let filename = if number == 0 {
            format!("{title}.txt")
        } else {
            format!("{title} ({number}).txt")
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
fn available_rename_filename(
    directory: &Path,
    title: &str,
    current_filename: &str,
) -> Result<String, String> {
    let mut number = 0_u64;

    loop {
        let filename = if number == 0 {
            format!("{title}.txt")
        } else {
            format!("{title} ({number}).txt")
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
pub fn save_note(
    app: AppHandle,
    note: String,
    current_filename: Option<String>,
) -> Result<String, String> {
    if let Some(filename) = &current_filename {
        validate_filename(filename)?;
    }

    let first_line = note.split('\n').next().unwrap_or_default();
    let title = match &current_filename {
        Some(filename) => {
            let current_title = Path::new(filename)
                .file_stem()
                .and_then(|stem| stem.to_str())
                .unwrap_or("メモ");
            let content_title = title_from_first_line(first_line);

            if first_line.trim().is_empty() || is_numbered_copy(current_title, &content_title) {
                current_title.to_owned()
            } else {
                content_title
            }
        }
        None => title_from_first_line(first_line),
    };
    let directory = notes_directory(&app)?;

    let Some(current_filename) = current_filename else {
        return save_new_note(&directory, &title, &note);
    };

    let filename = available_rename_filename(&directory, &title, &current_filename)?;
    let next_path = directory.join(&filename);
    let current_path = directory.join(&current_filename);
    if current_filename != filename {
        fs::rename(&current_path, &next_path)
            .map_err(|error| format!("メモの名前を変更できませんでした: {error}"))?;
        if let Err(error) = write_note_atomically(&directory, &filename, &note) {
            // 書き込みに失敗しても元の内容は残っているので、名前だけ戻します。
            let _ = fs::rename(&next_path, &current_path);
            return Err(error);
        }
    } else {
        write_note_atomically(&directory, &filename, &note)?;
    }

    Ok(filename)
}

#[tauri::command]
/// 現在のメモを別のファイルとして保存し、保存したファイル名を返します。
pub fn save_note_as_new(
    app: AppHandle,
    note: String,
    current_filename: Option<String>,
) -> Result<String, String> {
    if let Some(filename) = &current_filename {
        validate_filename(filename)?;
    }

    let first_line = note.split('\n').next().unwrap_or_default();
    let title = match &current_filename {
        Some(filename) if first_line.trim().is_empty() => Path::new(filename)
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or("メモ")
            .to_owned(),
        _ => title_from_first_line(first_line),
    };
    let directory = notes_directory(&app)?;
    save_new_note(&directory, &title, &note)
}

#[tauri::command]
/// 更新日時の新しい順で `.txt` メモの一覧を返します。
pub fn list_notes(app: AppHandle) -> Result<Vec<NoteSummary>, String> {
    let directory = notes_directory(&app)?;
    let entries = fs::read_dir(&directory)
        .map_err(|error| format!("メモ一覧を読み込めませんでした: {error}"))?;
    let mut notes = Vec::new();

    for entry in entries {
        let entry = entry.map_err(|error| format!("メモ一覧を読み込めませんでした: {error}"))?;
        if !entry
            .file_type()
            .map_err(|error| format!("メモの情報を読み込めませんでした: {error}"))?
            .is_file()
        {
            continue;
        }

        let filename = entry.file_name().to_string_lossy().into_owned();
        if !filename.to_ascii_lowercase().ends_with(".txt") {
            continue;
        }

        let updated_at = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis().min(u64::MAX as u128) as u64)
            .unwrap_or_default();
        notes.push(NoteSummary {
            filename,
            updated_at,
        });
    }

    notes.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    Ok(notes)
}

#[tauri::command]
/// 指定したファイル名のメモを読み込みます。
pub fn open_note(app: AppHandle, filename: String) -> Result<NoteDocument, String> {
    validate_filename(&filename)?;
    let path = notes_directory(&app)?.join(&filename);
    let content =
        fs::read_to_string(path).map_err(|error| format!("メモを読み込めませんでした: {error}"))?;
    Ok(NoteDocument { filename, content })
}

#[tauri::command]
/// 指定したファイル名のメモを削除します。
pub fn delete_note(app: AppHandle, filename: String) -> Result<(), String> {
    validate_filename(&filename)?;
    let path = notes_directory(&app)?.join(filename);
    fs::remove_file(path).map_err(|error| format!("メモを削除できませんでした: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_directory(name: &str) -> PathBuf {
        let directory =
            std::env::temp_dir().join(format!("mayo-notes-test-{}-{name}", std::process::id()));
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

        let filename = save_new_note(&directory, "買い物", "本文").unwrap();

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

        let filename = available_rename_filename(&directory, "買い物", "旅行.txt").unwrap();

        assert_eq!(filename, "買い物.txt");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn rename_filename_uses_number_when_title_is_taken() {
        let directory = test_directory("taken");
        fs::write(directory.join("買い物.txt"), "").unwrap();
        fs::write(directory.join("買い物 (1).txt"), "").unwrap();

        let filename = available_rename_filename(&directory, "買い物", "旅行.txt").unwrap();

        assert_eq!(filename, "買い物 (2).txt");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn rename_filename_keeps_current_name_when_unchanged() {
        let directory = test_directory("unchanged");
        fs::write(directory.join("買い物 (1).txt"), "").unwrap();

        let filename =
            available_rename_filename(&directory, "買い物 (1)", "買い物 (1).txt").unwrap();

        assert_eq!(filename, "買い物 (1).txt");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn rename_filename_keeps_current_name_for_case_only_change() {
        let directory = test_directory("case-only");
        fs::write(directory.join("Foo.txt"), "").unwrap();

        let filename = available_rename_filename(&directory, "foo", "Foo.txt").unwrap();

        assert_eq!(filename, "Foo.txt");
        fs::remove_dir_all(directory).unwrap();
    }
}
