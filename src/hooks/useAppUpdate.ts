import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { isDebugUpdateRequested } from "../api";
import { getErrorMessage } from "../errors";

/**
 * アップデートの確認・ダウンロード・適用待ち状態をまとめたフックです。
 * 適用そのものはアプリ終了の流れと絡むため、終了側から
 * `installIfPending` を呼んで結果を受け取る形にしています。
 */
export function useAppUpdate() {
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const [isDebugUpdate, setIsDebugUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<number | null>(null);
  const [isUpdateDownloading, setIsUpdateDownloading] = useState(false);
  const [isUpdateReady, setIsUpdateReady] = useState(false);
  const [updateError, setUpdateError] = useState("");
  const installUpdateAfterQuitRef = useRef(false);
  // 終了時の後始末で最新の準備完了状態を見るためのrefです。
  const isUpdateReadyRef = useRef(false);
  // 破棄時に止められるよう、デバッグ進捗のタイマーはrefで持ちます。
  const debugProgressTimerRef = useRef<number | undefined>(undefined);

  /**
   * アップデートまわりの状態を初期状態へ戻します。
   * 破棄・確認失敗・ダウンロード失敗の後始末はここに寄せ、
   * 進捗や準備完了フラグが残らないようにします。
   */
  const resetUpdateState = useCallback(() => {
    if (debugProgressTimerRef.current !== undefined) {
      window.clearInterval(debugProgressTimerRef.current);
      debugProgressTimerRef.current = undefined;
    }
    setAvailableUpdate(null);
    setIsDebugUpdate(false);
    setUpdateProgress(null);
    setIsUpdateDownloading(false);
    setIsUpdateReady(false);
    setUpdateError("");
    isUpdateReadyRef.current = false;
    installUpdateAfterQuitRef.current = false;
  }, []);

  useEffect(() => {
    if (!isTauri()) return;

    let disposed = false;
    let updateToClose: Update | null = null;
    void (async () => {
      const debugUpdateRequested = await isDebugUpdateRequested();
      if (disposed) return;
      if (debugUpdateRequested) {
        setIsDebugUpdate(true);
        setUpdateProgress(0);
        setIsUpdateDownloading(true);
        let progress = 0;
        debugProgressTimerRef.current = window.setInterval(() => {
          progress = Math.min(progress + 10, 100);
          setUpdateProgress(progress);
          if (progress === 100) {
            window.clearInterval(debugProgressTimerRef.current);
            debugProgressTimerRef.current = undefined;
            setIsUpdateDownloading(false);
            isUpdateReadyRef.current = true;
            setIsUpdateReady(true);
          }
        }, 250);
        return;
      }
      if (import.meta.env.DEV) return;

      const update = await check();
      if (disposed) {
        await update?.close();
        return;
      }
      if (!update) return;
      updateToClose = update;
      setAvailableUpdate(update);
      setIsUpdateDownloading(true);
      let totalBytes: number | undefined;
      let downloadedBytes = 0;
      await update.download((event) => {
        if (event.event === "Started") {
          totalBytes = event.data.contentLength;
          setUpdateProgress(totalBytes ? 0 : null);
        } else if (event.event === "Progress") {
          downloadedBytes += event.data.chunkLength;
          const progress = totalBytes
            ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
            : null;
          // 整数%が変わったときだけ更新し、進捗イベントごとの再描画を避けます。
          setUpdateProgress((previous) => (previous === progress ? previous : progress));
        } else if (event.event === "Finished") {
          setUpdateProgress(100);
        }
      });
      if (!disposed) {
        setIsUpdateDownloading(false);
        isUpdateReadyRef.current = true;
        setIsUpdateReady(true);
      }
    })().catch((error: unknown) => {
      if (!disposed) {
        // 失敗した対象や進捗は残さず、エラー表示だけを残します。
        resetUpdateState();
        setUpdateError(getErrorMessage(error, "アップデートを確認できませんでした。"));
      }
    });

    return () => {
      disposed = true;
      if (debugProgressTimerRef.current !== undefined) {
        window.clearInterval(debugProgressTimerRef.current);
        debugProgressTimerRef.current = undefined;
      }
      if (updateToClose && !isUpdateReadyRef.current) void updateToClose.close();
    };
  }, [resetUpdateState]);

  /** ダウンロード済みアップデートを破棄して、表示を消します。 */
  async function deferUpdate() {
    const update = availableUpdate;
    resetUpdateState();
    if (update) await update.close();
  }

  /**
   * 「更新する」が押されたときの準備をします。
   * 戻り値は、デバッグ表示を消したか、未保存確認が必要か、
   * そのまま終了処理へ進んでよいか、対象が無いかを示します。
   */
  async function prepareInstall(
    isDirty: boolean,
  ): Promise<"deferred" | "needs-confirmation" | "ready" | "none"> {
    if (isDebugUpdate) {
      await deferUpdate();
      return "deferred";
    }
    // ダウンロードが終わっていない対象は、適用待ちにしません。
    if (!availableUpdate || !isUpdateReadyRef.current) return "none";
    setUpdateError("");
    installUpdateAfterQuitRef.current = true;
    return isDirty ? "needs-confirmation" : "ready";
  }

  /**
   * 終了処理から呼びます。適用待ちのアップデートがあれば適用を試みます。
   * `attempted` が true のときは、成功・失敗にかかわらず通常の終了処理には進みません。
   */
  async function installIfPending(): Promise<{ attempted: boolean; error: string | null }> {
    if (!installUpdateAfterQuitRef.current || !availableUpdate || !isUpdateReadyRef.current) {
      // 準備が整っていない適用待ちは、後から勝手に適用されないよう消します。
      installUpdateAfterQuitRef.current = false;
      return { attempted: false, error: null };
    }
    try {
      await availableUpdate.install();
      return { attempted: true, error: null };
    } catch (error) {
      installUpdateAfterQuitRef.current = false;
      const message = getErrorMessage(error, "アップデートを適用できませんでした。");
      setUpdateError(message);
      return { attempted: true, error: message };
    }
  }

  /** 適用待ちを取り消します（終了確認でキャンセルされたときなど）。 */
  function cancelPendingInstall() {
    installUpdateAfterQuitRef.current = false;
  }

  /** エラー表示だけを消します。 */
  function dismissUpdateError() {
    setUpdateError("");
  }

  return {
    // 対象そのものは表示側で使わないため、有無だけを渡します。
    hasAvailableUpdate: availableUpdate !== null,
    isDebugUpdate,
    updateProgress,
    isUpdateDownloading,
    isUpdateReady,
    updateError,
    prepareInstall,
    installIfPending,
    cancelPendingInstall,
    dismissUpdateError,
  };
}
