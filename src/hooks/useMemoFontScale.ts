import { useEffect, useRef, useState } from "react";
import { loadMemoFontScale, saveMemoFontScale } from "../api";

export const MEMO_FONT_SCALE_MIN = 50;
export const MEMO_FONT_SCALE_MAX = 200;
export const MEMO_FONT_SCALE_STEP = 10;
export const MEMO_FONT_SCALE_DEFAULT = 100;

/** 倍率を範囲内に収め、10%刻みに丸めます。 */
export function clampMemoFontScale(scale: number): number {
  const stepped = Math.round(scale / MEMO_FONT_SCALE_STEP) * MEMO_FONT_SCALE_STEP;
  return Math.min(MEMO_FONT_SCALE_MAX, Math.max(MEMO_FONT_SCALE_MIN, stepped));
}

/** メモ本文の文字倍率の読み込み・変更・保存をまとめたフックです。 */
export function useMemoFontScale() {
  const [fontScale, setFontScale] = useState(MEMO_FONT_SCALE_DEFAULT);
  const fontScaleRef = useRef(fontScale);
  fontScaleRef.current = fontScale;
  // 起動直後の変更を、後から解決した読み込み結果で上書きしません。
  const touchedRef = useRef(false);

  useEffect(() => {
    void loadMemoFontScale()
      .then((scale) => {
        if (!touchedRef.current) setFontScale(clampMemoFontScale(scale));
      })
      .catch((error: unknown) => console.error("文字倍率を読み込めませんでした。", error));
  }, []);

  /** 倍率を保存し、失敗したらログに残します。 */
  function persistFontScale(scale: number) {
    void saveMemoFontScale(scale).catch((error: unknown) =>
      console.error("文字倍率を保存できませんでした。", error),
    );
  }

  function changeFontScale(next: number, shouldSave = true) {
    touchedRef.current = true;
    const clamped = clampMemoFontScale(next);
    if (clamped === fontScaleRef.current) return;
    setFontScale(clamped);
    if (shouldSave) persistFontScale(clamped);
  }

  /** スライダーのドラッグ中は表示だけ変え、離したときに保存します。 */
  function previewFontScale(next: number) {
    changeFontScale(next, false);
  }

  function commitFontScale(next: number) {
    touchedRef.current = true;
    const clamped = clampMemoFontScale(next);
    setFontScale(clamped);
    persistFontScale(clamped);
  }

  return {
    fontScale,
    zoomIn: () => changeFontScale(fontScaleRef.current + MEMO_FONT_SCALE_STEP),
    zoomOut: () => changeFontScale(fontScaleRef.current - MEMO_FONT_SCALE_STEP),
    resetZoom: () => changeFontScale(MEMO_FONT_SCALE_DEFAULT),
    previewFontScale,
    commitFontScale,
  };
}
