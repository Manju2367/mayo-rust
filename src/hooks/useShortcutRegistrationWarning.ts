import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useToast } from "@astryxdesign/core/Toast";
import { loadShortcutRegistrationError } from "../api";

/**
 * グローバルショートカット（Ctrl+Alt+M）の登録に失敗していたら、
 * 起動直後に一度だけToastで知らせるフックです。
 *
 * 登録はRust側のsetupで走るため、イベントだけでは待ち受け開始前に
 * 届いて消えることがあります。先にイベントを待ち受けてから、
 * 状態として残っている失敗理由も確認する二重の経路にし、
 * ToastのuniqueIDで重複表示を防ぎます。
 */
export function useShortcutRegistrationWarning() {
  const showToast = useToast();

  useEffect(() => {
    if (!isTauri()) return;

    let disposed = false;
    let unlisten: (() => void) | undefined;

    function warn() {
      showToast({
        type: "error",
        body: "Ctrl+Alt+Mを登録できませんでした。他のアプリが使用している可能性があります。トレイから開けます。",
        uniqueID: "shortcut-registration-error",
      });
    }

    void listen("shortcut-registration-failed", warn).then((stopListening) => {
      if (disposed) stopListening();
      else unlisten = stopListening;
    });

    void loadShortcutRegistrationError()
      .then((error) => {
        if (!disposed && error !== null) warn();
      })
      .catch((error: unknown) =>
        console.error("ショートカット登録状態を確認できませんでした。", error),
      );

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [showToast]);
}
