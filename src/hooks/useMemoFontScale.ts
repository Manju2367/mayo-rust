import { useCallback, useEffect, useRef, useState } from "react";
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
  const persistFontScale = useCallback((scale: number) => {
    void saveMemoFontScale(scale).catch((error: unknown) =>
      console.error("文字倍率を保存できませんでした。", error),
    );
  }, []);

  const changeFontScale = useCallback(
    (next: number, shouldSave = true) => {
      touchedRef.current = true;
      const clamped = clampMemoFontScale(next);
      if (clamped === fontScaleRef.current) return;
      setFontScale(clamped);
      if (shouldSave) persistFontScale(clamped);
    },
    [persistFontScale],
  );

  /** スライダーのドラッグ中は表示だけ変え、離したときに保存します。 */
  const previewFontScale = useCallback(
    (next: number) => changeFontScale(next, false),
    [changeFontScale],
  );

  const commitFontScale = useCallback(
    (next: number) => {
      touchedRef.current = true;
      const clamped = clampMemoFontScale(next);
      setFontScale(clamped);
      persistFontScale(clamped);
    },
    [persistFontScale],
  );

  // 呼び出し側で memo 化した部品へ渡しても再描画を招かないよう、参照を安定させます。
  const zoomIn = useCallback(
    () => changeFontScale(fontScaleRef.current + MEMO_FONT_SCALE_STEP),
    [changeFontScale],
  );
  const zoomOut = useCallback(
    () => changeFontScale(fontScaleRef.current - MEMO_FONT_SCALE_STEP),
    [changeFontScale],
  );
  const resetZoom = useCallback(() => changeFontScale(MEMO_FONT_SCALE_DEFAULT), [changeFontScale]);

  return {
    fontScale,
    zoomIn,
    zoomOut,
    resetZoom,
    previewFontScale,
    commitFontScale,
  };
}
