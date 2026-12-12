import { useEffect, useState } from "react";
import { loadThemeMode, saveThemeMode, type ThemeMode } from "../api";

/** テーマモードの読み込み・切り替え・保存をまとめたフックです。 */
export function useThemeMode(): [ThemeMode, (mode: ThemeMode) => Promise<void>] {
  const [themeMode, setThemeMode] = useState<ThemeMode>("light");

  useEffect(() => {
    void loadThemeMode()
      .then(setThemeMode)
      .catch((error: unknown) => console.error("テーマ設定を読み込めませんでした。", error));
  }, []);

  async function changeThemeMode(mode: ThemeMode) {
    setThemeMode(mode);
    try {
      await saveThemeMode(mode);
    } catch (error) {
      console.error("テーマ設定を保存できませんでした。", error);
    }
  }

  return [themeMode, changeThemeMode];
}
