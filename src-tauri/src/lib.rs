mod notes;
mod settings;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, Position, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_prevent_default::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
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
                            let _ = window.show();
                            let _ = window.set_focus();
                            let _ = window.emit("window-shown", ());
                        }
                    }
                })
                .build(),
        )
        .setup(|app| {
            app.global_shortcut().register("CommandOrControl+Alt+M")?;
            if let Some(window) = app.get_webview_window("main") {
                window.set_fullscreen(true)?;

                let window_clone = window.clone();
                window_clone.on_window_event(move |e| {
                    if let WindowEvent::Moved(_) = e {
                        if let (Ok(Some(primary_monitor)), Ok(Some(current_monitor))) = (window.primary_monitor(), window.current_monitor()) {
                            if primary_monitor.position() != current_monitor.position() {
                                let _ = window.set_fullscreen(false);
                                let _ = window.set_position(Position::Physical(*primary_monitor.position()));
                                let _ = window.set_fullscreen(true);
                            }
                        }
                    }
                });
            }

            let quit = MenuItem::with_id(app, "quit", "終了", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&quit])?;
            let mut tray = TrayIconBuilder::new().tooltip("Mayo");
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.menu(&menu)
                .on_menu_event(|app, event| {
                    if event.id() == "quit" {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                            let _ = window.emit("tray-quit-request", ());
                        }
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(window) = tray.app_handle().get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                            let _ = window.emit("window-shown", ());
                        }
                    }
                })
                .build(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            notes::save_note,
            notes::save_note_as_new,
            notes::list_notes,
            notes::open_note,
            notes::delete_note,
            settings::load_theme_mode,
            settings::save_theme_mode,
            debug_update_requested,
            exit_app
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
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
