mod atomic_write;
mod notes;
mod settings;
#[cfg(test)]
mod test_support;

use std::sync::Mutex;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Position, WindowEvent};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// ショートカット登録に失敗した理由を、フロントエンドが起動後に
/// 一度だけ通知できるよう保持します。登録はsetupで走るため、
/// イベントだけだとフロントエンドの待ち受け開始前に届いて
/// 消えてしまうことがあります。
#[derive(Default)]
struct ShortcutRegistrationError(Mutex<Option<String>>);

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // 二重起動を防ぎ、後発の起動では既存ウィンドウを表示します。
        // 他のプラグインより先に登録する必要があります。
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app, "window-shown");
        }))
        .manage(ShortcutRegistrationError::default())
        .plugin(tauri_plugin_prevent_default::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("Mayo")
                .build(),
        )
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    if let Some(window) = app.get_webview_window("main") {
                        if window.is_visible().unwrap_or(false) {
                            let _ = window.hide();
                        } else {
                            show_main_window(app, "window-shown");
                        }
                    }
                })
                .build(),
        )
        .setup(|app| {
            // 前回書き込み中に落ちて残った一時ファイルのうち、十分に
            // 古いものだけを掃除します。失敗しても起動は続けます。
            notes::cleanup_stale_save_temporaries(app.handle());
            settings::cleanup_stale_save_temporaries(app.handle());
            // 他アプリや起動中のMayo自身が掴んでいると登録に失敗します。
            // トレイから開く代替経路があるため、失敗しても起動は続けます。
            if let Err(error) = app.global_shortcut().register("CommandOrControl+Alt+M") {
                eprintln!("グローバルショートカットを登録できませんでした: {error}");
                // releaseビルドではstderrが見えないため、フロントエンドへ
                // 伝えてToastで一度だけ知らせます。待ち受け開始前でも
                // 取りこぼさないよう、状態にも残して後から引ける形にします。
                if let Ok(mut stored) = app.state::<ShortcutRegistrationError>().0.lock() {
                    *stored = Some(error.to_string());
                }
                let _ = app.emit("shortcut-registration-failed", ());
            }
            if let Some(window) = app.get_webview_window("main") {
                window.set_fullscreen(true)?;

                let window_clone = window.clone();
                window_clone.on_window_event(move |e| {
                    if let WindowEvent::Moved(_) = e
                        && let (Ok(Some(primary_monitor)), Ok(Some(current_monitor))) =
                            (window.primary_monitor(), window.current_monitor())
                        && primary_monitor.position() != current_monitor.position()
                    {
                        let _ = window.set_fullscreen(false);
                        let _ =
                            window.set_position(Position::Physical(*primary_monitor.position()));
                        let _ = window.set_fullscreen(true);
                    }
                });
            }

            let autostart_enabled = app.autolaunch().is_enabled().unwrap_or(false);
            let autostart = CheckMenuItem::with_id(
                app,
                "autostart",
                "スタートアップ",
                true,
                autostart_enabled,
                None::<&str>,
            )?;
            let separator = PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "終了", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&autostart, &separator, &quit])?;
            let autostart_item = autostart.clone();
            let mut tray =
                TrayIconBuilder::new().tooltip(format!("Mayo v{}", env!("CARGO_PKG_VERSION")));
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.menu(&menu)
                .on_menu_event(move |app, event| {
                    if event.id() == "autostart" {
                        // 切り替えに失敗した場合は実際の登録状態へチェックを戻す。
                        let enabled = toggle_autostart(app);
                        let _ = autostart_item.set_checked(enabled);
                    } else if event.id() == "quit" {
                        show_main_window(app, "tray-quit-request");
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle(), "window-shown");
                    }
                })
                .build(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            notes::save_note,
            notes::save_note_as_new,
            notes::list_notes,
            notes::search_notes,
            notes::open_note,
            notes::delete_note,
            settings::load_theme_mode,
            settings::save_theme_mode,
            settings::load_memo_font_scale,
            settings::save_memo_font_scale,
            debug_update_requested,
            shortcut_registration_error,
            exit_app
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// メインウィンドウを表示してフォーカスし、指定したイベントで
/// フロントエンドへ知らせます。トレイクリック、二重起動時の
/// 既存ウィンドウ表示、ショートカットでの表示、トレイからの
/// 終了要求で共通に使います。
fn show_main_window(app: &AppHandle, event_name: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.emit(event_name, ());
    }
}

/// ショートカット登録に失敗していた場合は、その理由を返します。
/// フロントエンドが起動直後に一度だけ確認して通知に使います。
#[tauri::command]
fn shortcut_registration_error(
    state: tauri::State<'_, ShortcutRegistrationError>,
) -> Option<String> {
    state.0.lock().ok().and_then(|stored| stored.clone())
}

/// Windows起動時の自動起動を切り替え、切り替え後の登録状態を返します。
///
/// 現在の状態を取得できない場合は切り替えを行わず、未登録として返します。
fn toggle_autostart(app: &AppHandle) -> bool {
    let autostart = app.autolaunch();
    match autostart.is_enabled() {
        Ok(true) => {
            let _ = autostart.disable();
        }
        Ok(false) => {
            let _ = autostart.enable();
        }
        Err(_) => return false,
    }
    autostart.is_enabled().unwrap_or(false)
}

/// 起動引数に `--debug-update` が含まれているかを返します。
#[tauri::command]
fn debug_update_requested() -> bool {
    std::env::args_os().any(|argument| argument == "--debug-update")
}

#[tauri::command]
fn exit_app(app: tauri::AppHandle) {
    app.exit(0);
}
