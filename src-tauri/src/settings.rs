use serde::{Deserialize, Serialize};
use std::fs;
use tauri::{AppHandle, Manager};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppSettings {
    theme_mode: String,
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

#[tauri::command]
pub fn load_theme_mode(app: AppHandle) -> Result<String, String> {
    let path = settings_path(&app)?;
    let contents = match fs::read_to_string(path) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok("light".to_owned()),
        Err(error) => return Err(format!("テーマ設定を読み込めませんでした: {error}")),
    };
    let settings: AppSettings = serde_json::from_str(&contents)
        .map_err(|error| format!("テーマ設定を解析できませんでした: {error}"))?;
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
    let settings = AppSettings { theme_mode: mode };
    let contents = serde_json::to_string_pretty(&settings)
        .map_err(|error| format!("テーマ設定を保存できませんでした: {error}"))?;
    fs::write(settings_path(&app)?, contents)
        .map_err(|error| format!("テーマ設定を保存できませんでした: {error}"))
}
