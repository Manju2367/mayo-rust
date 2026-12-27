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
