import { useEffect, useRef, useState } from "react";
import { loadThemeMode, saveThemeMode, type ThemeMode } from "../api";

/** テーマモードの読み込み・切り替え・保存をまとめたフックです。 */
export function useThemeMode(): [ThemeMode, (mode: ThemeMode) => Promise<void>] {
  const [themeMode, setThemeMode] = useState<ThemeMode>("light");
  // 起動直後の切り替えを、後から解決した読み込み結果で上書きしません。
  const touchedRef = useRef(false);

  useEffect(() => {
    void loadThemeMode()
      .then((mode) => {
        if (!touchedRef.current) setThemeMode(mode);
      })
      .catch((error: unknown) => console.error("テーマ設定を読み込めませんでした。", error));
  }, []);

  async function changeThemeMode(mode: ThemeMode) {
    touchedRef.current = true;
    setThemeMode(mode);
    try {
      await saveThemeMode(mode);
    } catch (error) {
      console.error("テーマ設定を保存できませんでした。", error);
    }
  }

  return [themeMode, changeThemeMode];
}
