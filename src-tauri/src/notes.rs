use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::io::{self, ErrorKind};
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyImportResult {
    source_found: bool,
    imported: usize,
    skipped: usize,
    failed: usize,
    errors: Vec<String>,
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
        Some(filename) if first_line.trim().is_empty() => Path::new(filename)
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or("メモ")
            .to_owned(),
        _ => title_from_first_line(first_line),
    };
    let filename = format!("{title}.txt");
    let directory = notes_directory(&app)?;
    let next_path = directory.join(&filename);

    if let Some(current_filename) = current_filename {
        let current_path = directory.join(&current_filename);
        if current_filename != filename {
            if next_path.exists() {
                return Err(format!("ファイル {filename} は既に存在します。"));
            }

            fs::rename(&current_path, &next_path)
                .map_err(|error| format!("メモの名前を変更できませんでした: {error}"))?;
            if let Err(error) = fs::write(&next_path, note) {
                let _ = fs::rename(&next_path, &current_path);
                return Err(format!("メモを保存できませんでした: {error}"));
            }
        } else {
            fs::write(&next_path, note)
                .map_err(|error| format!("メモを保存できませんでした: {error}"))?;
        }
    } else {
        fs::write(&next_path, note)
            .map_err(|error| format!("メモを保存できませんでした: {error}"))?;
    }

    Ok(filename)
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

#[tauri::command]
/// `%APPDATA%/Mayo/notes` の `.txt` を上書きせずアプリへ取り込みます。
pub fn import_legacy_notes(app: AppHandle) -> Result<LegacyImportResult, String> {
    let Some(app_data) = std::env::var_os("APPDATA").map(PathBuf::from) else {
        return Err("旧Mayoの保存先を確認できませんでした。".to_owned());
    };
    let source_directory = app_data.join("Mayo").join("notes");
    if !source_directory.is_dir() {
        return Ok(LegacyImportResult {
            source_found: false,
            imported: 0,
            skipped: 0,
            failed: 0,
            errors: Vec::new(),
        });
    }

    let destination_directory = notes_directory(&app)?;
    let entries = fs::read_dir(&source_directory)
        .map_err(|error| format!("旧Mayoのメモ一覧を読み込めませんでした: {error}"))?;
    let mut result = LegacyImportResult {
        source_found: true,
        imported: 0,
        skipped: 0,
        failed: 0,
        errors: Vec::new(),
    };

    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                result.failed += 1;
                result.errors.push(format!("一覧項目: {error}"));
                continue;
            }
        };
        let file_type = match entry.file_type() {
            Ok(file_type) => file_type,
            Err(error) => {
                result.failed += 1;
                result.errors.push(format!("項目情報: {error}"));
                continue;
            }
        };
        if !file_type.is_file() {
            continue;
        }

        let filename = entry.file_name();
        let Some(filename_text) = filename.to_str() else {
            result.failed += 1;
            result
                .errors
                .push("ファイル名を読み取れないメモがあります。".to_owned());
            continue;
        };
        if !filename_text.to_ascii_lowercase().ends_with(".txt") {
            continue;
        }

        let destination = destination_directory.join(filename_text);
        let mut target = match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination)
        {
            Ok(target) => target,
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                result.skipped += 1;
                continue;
            }
            Err(error) => {
                result.failed += 1;
                result.errors.push(format!("{filename_text}: {error}"));
                continue;
            }
        };

        let copy_result = (|| {
            let mut source = fs::File::open(entry.path())?;
            io::copy(&mut source, &mut target).map(|_| ())
        })();
        match copy_result {
            Ok(()) => result.imported += 1,
            Err(error) => {
                drop(target);
                let _ = fs::remove_file(&destination);
                result.failed += 1;
                result.errors.push(format!("{filename_text}: {error}"));
            }
        }
    }

    Ok(result)
}
