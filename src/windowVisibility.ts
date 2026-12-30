import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

/**
 * メインウィンドウを隠します。Tauriの外（ブラウザでの確認など）では
 * 何もしません。Esc・空白クリック・フォーカス喪失の各経路で共通に使います。
 */
export function hideMainWindow(): void {
  if (isTauri()) void getCurrentWindow().hide();
}
