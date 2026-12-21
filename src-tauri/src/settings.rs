use serde::{Deserialize, Serialize};
use std::fs;
use tauri::{AppHandle, Manager};

pub const MEMO_FONT_SCALE_MIN: u32 = 50;
pub const MEMO_FONT_SCALE_MAX: u32 = 200;
pub const MEMO_FONT_SCALE_DEFAULT: u32 = 100;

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

fn settings_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let directory = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("設定フォルダーを取得できませんでした: {error}"))?;
    fs::create_dir_all(&directory)
        .map_err(|error| format!("設定フォルダーを作成できませんでした: {error}"))?;
    Ok(directory.join("settings.json"))
}

fn load_settings(app: &AppHandle) -> Result<AppSettings, String> {
    let path = settings_path(app)?;
    let contents = match fs::read_to_string(path) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(AppSettings::default());
        }
        Err(error) => return Err(format!("設定を読み込めませんでした: {error}")),
    };
    serde_json::from_str(&contents).map_err(|error| format!("設定を解析できませんでした: {error}"))
}

fn save_settings(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    let contents = serde_json::to_string_pretty(settings)
        .map_err(|error| format!("設定を保存できませんでした: {error}"))?;
    fs::write(settings_path(app)?, contents)
        .map_err(|error| format!("設定を保存できませんでした: {error}"))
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
    let mut settings = load_settings(&app).unwrap_or_default();
    settings.theme_mode = mode;
    save_settings(&app, &settings)
}

#[tauri::command]
pub fn load_memo_font_scale(app: AppHandle) -> Result<u32, String> {
    Ok(clamp_memo_font_scale(load_settings(&app)?.memo_font_scale))
}

#[tauri::command]
pub fn save_memo_font_scale(app: AppHandle, scale: u32) -> Result<(), String> {
    let mut settings = load_settings(&app).unwrap_or_default();
    settings.memo_font_scale = clamp_memo_font_scale(scale);
    save_settings(&app, &settings)
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
