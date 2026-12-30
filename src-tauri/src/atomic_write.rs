use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::Path;

/// 一時ファイルへ書いてから置き換えることで、書き込み中に落ちても
/// 既存ファイルが途中で切れた状態にならないようにします。
///
/// `failure_message` は失敗時に返すエラーメッセージの接頭辞です。
pub fn write_atomically(
    directory: &Path,
    filename: &str,
    contents: &str,
    failure_message: &str,
) -> Result<(), String> {
    let target_path = directory.join(filename);
    let mut attempt = 0_u64;

    let (temporary_path, mut temporary_file) = loop {
        // 一覧に出ないようメモ以外の拡張子の名前を使います。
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
                    .ok_or_else(|| format!("{failure_message}。"))?;
            }
            Err(error) => return Err(format!("{failure_message}: {error}")),
        }
    };

    let write_result = temporary_file
        .write_all(contents.as_bytes())
        .and_then(|()| temporary_file.sync_all());
    drop(temporary_file);
    if let Err(error) = write_result {
        let _ = fs::remove_file(&temporary_path);
        return Err(format!("{failure_message}: {error}"));
    }

    if let Err(error) = fs::rename(&temporary_path, &target_path) {
        let _ = fs::remove_file(&temporary_path);
        return Err(format!("{failure_message}: {error}"));
    }

    Ok(())
}

/// 掃除対象とみなす一時ファイルの古さです。書き込み中のものを
/// 誤って消さないよう、十分に長く取ります。
const STALE_TEMPORARY_AGE: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

/// Mayo自身が作る一時ファイルの名前かどうかを返します。
/// 形式は `.mayo-save-{プロセスID}-{試行回数}.tmp` で、数字以外が
/// 混ざる名前は対象にしません。
fn is_save_temporary_filename(filename: &str) -> bool {
    let Some(rest) = filename
        .strip_prefix(".mayo-save-")
        .and_then(|rest| rest.strip_suffix(".tmp"))
    else {
        return false;
    };
    let mut parts = rest.split('-');
    let (Some(process_id), Some(attempt), None) = (parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    [process_id, attempt]
        .iter()
        .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
}

/// 書き込み中に落ちて残った一時ファイルのうち、十分に古いものだけを
/// 消します。対象はMayo自身の一時ファイル命名に厳密に一致する
/// 通常ファイルに限り、メモ本体には触れません。失敗しても起動を
/// 止める理由にはならないため、個別のエラーは無視します。
pub fn cleanup_stale_temporary_files(directory: &Path, now: std::time::SystemTime) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let filename = entry.file_name();
        let Some(filename) = filename.to_str() else {
            continue;
        };
        if !is_save_temporary_filename(filename) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        let Ok(modified) = metadata.modified() else {
            continue;
        };
        if now
            .duration_since(modified)
            .is_ok_and(|age| age >= STALE_TEMPORARY_AGE)
        {
            let _ = fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_directory(name: &str) -> crate::test_support::TestDirectory {
        crate::test_support::TestDirectory::new(&format!("atomic-write-{name}"))
    }

    #[test]
    fn cleanup_removes_only_old_save_temporary_files() {
        let directory = test_directory("cleanup");
        let stale = directory.path().join(".mayo-save-1234-0.tmp");
        let similar_note = directory.path().join(".mayo-save-1234-0.txt");
        let similar_name = directory.path().join(".mayo-save-abc-0.tmp");
        let note = directory.path().join("買い物.txt");
        for path in [&stale, &similar_note, &similar_name, &note] {
            fs::write(path, "内容").unwrap();
        }

        // 作成直後の時刻では、まだ古くないため何も消えません。
        cleanup_stale_temporary_files(directory.path(), std::time::SystemTime::now());
        assert!(stale.exists());

        // 十分に時間が経った時点では、一時ファイルだけが消えます。
        let later = std::time::SystemTime::now() + STALE_TEMPORARY_AGE * 2;
        cleanup_stale_temporary_files(directory.path(), later);
        assert!(!stale.exists());
        assert!(similar_note.exists());
        assert!(similar_name.exists());
        assert!(note.exists());
    }

    #[test]
    fn save_temporary_filename_requires_exact_shape() {
        assert!(is_save_temporary_filename(".mayo-save-1-0.tmp"));
        assert!(!is_save_temporary_filename(".mayo-save-1.tmp"));
        assert!(!is_save_temporary_filename(".mayo-save-1-0-1.tmp"));
        assert!(!is_save_temporary_filename("mayo-save-1-0.tmp"));
        assert!(!is_save_temporary_filename(".mayo-save--0.tmp"));
    }
}
