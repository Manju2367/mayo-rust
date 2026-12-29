use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use tauri::{AppHandle, Manager};

pub const MEMO_FONT_SCALE_MIN: u32 = 50;
pub const MEMO_FONT_SCALE_MAX: u32 = 200;
pub const MEMO_FONT_SCALE_DEFAULT: u32 = 100;

const SETTINGS_FILENAME: &str = "settings.json";
/// 解析できない設定ファイルを退避する先の名前です。
const BROKEN_SETTINGS_FILENAME: &str = "settings.json.bak";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppSettings {
    theme_mode: String,
    // 旧バージョンの設定ファイルには無いため、欠けていたら既定値にします。
    #[serde(default = "default_memo_font_scale")]
    memo_font_scale: u32,
}

fn default_memo_font_scale() -> u32 {
    MEMO_FONT_SCALE_DEFAULT
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme_mode: "light".to_owned(),
            memo_font_scale: MEMO_FONT_SCALE_DEFAULT,
        }
    }
}

fn settings_directory(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("設定フォルダーを取得できませんでした: {error}"))?;
    fs::create_dir_all(&directory)
        .map_err(|error| format!("設定フォルダーを作成できませんでした: {error}"))?;
    Ok(directory)
}

/// 設定を読み込みます。
///
/// ファイルが無い場合は既定値を返します。解析できない場合は、壊れた
/// ファイルを退避してから既定値で続行します。退避しておくことで、
/// 後続の保存が元の内容を上書きして消してしまうことも、読み込みの
/// たびにエラーになり続けることも避けられます。退避自体に失敗した
/// 場合はエラーを返し、保存側で上書きしないようにします。
fn load_settings_from(directory: &Path) -> Result<AppSettings, String> {
    let path = directory.join(SETTINGS_FILENAME);
    // UTF-8として壊れたファイルもJSON解析失敗として扱い、退避対象に
    // するため、文字列ではなくバイト列で読みます。権限エラーなどの
    // 読み込み失敗は退避せず、エラーのまま返します。
    let contents = match fs::read(&path) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(AppSettings::default());
        }
        Err(error) => return Err(format!("設定を読み込めませんでした: {error}")),
    };
    match serde_json::from_slice(&contents) {
        Ok(settings) => Ok(settings),
        Err(_) => {
            let backup_path = directory.join(BROKEN_SETTINGS_FILENAME);
            fs::rename(&path, &backup_path)
                .map_err(|error| format!("壊れた設定ファイルを退避できませんでした: {error}"))?;
            Ok(AppSettings::default())
        }
    }
}

fn load_settings(app: &AppHandle) -> Result<AppSettings, String> {
    load_settings_from(&settings_directory(app)?)
}

/// 設定を保存します。書き込み途中で落ちても既存ファイルが
/// 途中で切れた状態にならないよう、メモ保存と同じ方式を使います。
fn save_settings_to(directory: &Path, settings: &AppSettings) -> Result<(), String> {
    let contents = serde_json::to_string_pretty(settings)
        .map_err(|error| format!("設定を保存できませんでした: {error}"))?;
    crate::atomic_write::write_atomically(
        directory,
        SETTINGS_FILENAME,
        &contents,
        "設定を保存できませんでした",
    )
}

fn save_settings(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    save_settings_to(&settings_directory(app)?, settings)
}

/// 倍率を範囲内に収め、10%刻みに丸めます。
fn clamp_memo_font_scale(scale: u32) -> u32 {
    let stepped = ((scale + 5) / 10) * 10;
    stepped.clamp(MEMO_FONT_SCALE_MIN, MEMO_FONT_SCALE_MAX)
}

#[tauri::command]
pub fn load_theme_mode(app: AppHandle) -> Result<String, String> {
    let settings = load_settings(&app)?;
    match settings.theme_mode.as_str() {
        "light" | "dark" => Ok(settings.theme_mode),
        _ => Ok("light".to_owned()),
    }
}

#[tauri::command]
pub fn save_theme_mode(app: AppHandle, mode: String) -> Result<(), String> {
    if mode != "light" && mode != "dark" {
        return Err("テーマモードが不正です。".to_owned());
    }
    // 他の設定を消さないよう、読み込んでから該当項目だけ書き換えます。
    // 読み込めない場合は既定値で上書きせず、エラーを返します。
    let mut settings = load_settings(&app)?;
    settings.theme_mode = mode;
    save_settings(&app, &settings)
}

#[tauri::command]
pub fn load_memo_font_scale(app: AppHandle) -> Result<u32, String> {
    Ok(clamp_memo_font_scale(load_settings(&app)?.memo_font_scale))
}

#[tauri::command]
pub fn save_memo_font_scale(app: AppHandle, scale: u32) -> Result<(), String> {
    let mut settings = load_settings(&app)?;
    settings.memo_font_scale = clamp_memo_font_scale(scale);
    save_settings(&app, &settings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn test_directory(name: &str) -> PathBuf {
        // 同じ名前のテストが並列実行されても衝突しないよう、呼び出しごとに
        // 連番を付けて一意なディレクトリにします。
        static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let sequence = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let directory = std::env::temp_dir().join(format!(
            "mayo-settings-test-{}-{name}-{sequence}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[test]
    fn clamp_rounds_to_step_and_range() {
        assert_eq!(clamp_memo_font_scale(100), 100);
        assert_eq!(clamp_memo_font_scale(104), 100);
        assert_eq!(clamp_memo_font_scale(105), 110);
        assert_eq!(clamp_memo_font_scale(10), MEMO_FONT_SCALE_MIN);
        assert_eq!(clamp_memo_font_scale(999), MEMO_FONT_SCALE_MAX);
    }

    #[test]
    fn old_settings_without_font_scale_use_default() {
        let settings: AppSettings =
            serde_json::from_str(r#"{"themeMode":"dark"}"#).expect("parse old settings");
        assert_eq!(settings.theme_mode, "dark");
        assert_eq!(settings.memo_font_scale, MEMO_FONT_SCALE_DEFAULT);
    }

    #[test]
    fn missing_settings_file_uses_default() {
        let directory = test_directory("missing");

        let settings = load_settings_from(&directory).unwrap();

        assert_eq!(settings.theme_mode, "light");
        assert_eq!(settings.memo_font_scale, MEMO_FONT_SCALE_DEFAULT);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn broken_settings_file_is_quarantined_and_default_is_used() {
        let directory = test_directory("broken");
        fs::write(directory.join(SETTINGS_FILENAME), "{\"themeMode\":").unwrap();

        let settings = load_settings_from(&directory).unwrap();

        assert_eq!(settings.theme_mode, "light");
        assert_eq!(settings.memo_font_scale, MEMO_FONT_SCALE_DEFAULT);
        // 壊れたファイルは退避され、元の内容が残ります。
        assert!(!directory.join(SETTINGS_FILENAME).exists());
        assert_eq!(
            fs::read_to_string(directory.join(BROKEN_SETTINGS_FILENAME)).unwrap(),
            "{\"themeMode\":"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn invalid_utf8_settings_file_is_quarantined_and_default_is_used() {
        let directory = test_directory("invalid-utf8");
        let broken = [0xff, 0xfe, b'{', b'}'];
        fs::write(directory.join(SETTINGS_FILENAME), broken).unwrap();

        let settings = load_settings_from(&directory).unwrap();

        assert_eq!(settings.theme_mode, "light");
        assert_eq!(settings.memo_font_scale, MEMO_FONT_SCALE_DEFAULT);
        assert!(!directory.join(SETTINGS_FILENAME).exists());
        assert_eq!(
            fs::read(directory.join(BROKEN_SETTINGS_FILENAME)).unwrap(),
            broken
        );

        // 退避後は保存も読み込みも通常通りできるようになります。
        save_settings_to(&directory, &settings).unwrap();
        let loaded = load_settings_from(&directory).unwrap();
        assert_eq!(loaded.theme_mode, "light");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn saving_after_quarantine_keeps_broken_file() {
        let directory = test_directory("save-after-broken");
        fs::write(directory.join(SETTINGS_FILENAME), "not json").unwrap();

        let mut settings = load_settings_from(&directory).unwrap();
        settings.theme_mode = "dark".to_owned();
        save_settings_to(&directory, &settings).unwrap();

        let loaded = load_settings_from(&directory).unwrap();
        assert_eq!(loaded.theme_mode, "dark");
        assert_eq!(
            fs::read_to_string(directory.join(BROKEN_SETTINGS_FILENAME)).unwrap(),
            "not json"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn save_replaces_content_without_leaving_temporary_file() {
        let directory = test_directory("atomic-save");
        fs::write(directory.join(SETTINGS_FILENAME), "古い内容").unwrap();

        let settings = AppSettings {
            theme_mode: "dark".to_owned(),
            memo_font_scale: 150,
        };
        save_settings_to(&directory, &settings).unwrap();

        let loaded = load_settings_from(&directory).unwrap();
        assert_eq!(loaded.theme_mode, "dark");
        assert_eq!(loaded.memo_font_scale, 150);
        let remaining: Vec<_> = fs::read_dir(&directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(remaining.len(), 1);
        fs::remove_dir_all(directory).unwrap();
    }
}
