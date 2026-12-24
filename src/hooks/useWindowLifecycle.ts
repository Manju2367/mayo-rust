import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { exitApp } from "../api";
import { getErrorMessage } from "../errors";
import type { useAppUpdate } from "./useAppUpdate";
import type { MemoEditorHandle } from "../components/MemoEditor";

type AppUpdate = ReturnType<typeof useAppUpdate>;

interface WindowLifecycleOptions {
  editor: RefObject<MemoEditorHandle | null>;
  currentPage: "memo" | "list";
  /** 検索欄が開いている間は、ページ切替でエディタへフォーカスを奪いません。 */
  isSearchOpen: boolean;
  isDirty: boolean;
  hasPendingAction: boolean;
  saveMemo: () => Promise<boolean>;
  prepareInstall: AppUpdate["prepareInstall"];
  installIfPending: AppUpdate["installIfPending"];
  cancelPendingInstall: AppUpdate["cancelPendingInstall"];
}

/**
 * ウィンドウの表示・フォーカス・終了まわりをまとめたフックです。
 * フォーカスを失ったら隠す、トレイや閉じる操作では未保存確認を出す、
 * アップデート適用を終了の流れに組み込む、といった連携を持ちます。
 */
export function useWindowLifecycle({
  editor,
  currentPage,
  isSearchOpen,
  isDirty,
  hasPendingAction,
  saveMemo,
  prepareInstall,
  installIfPending,
  cancelPendingInstall,
}: WindowLifecycleOptions) {
  const [isQuitDialogOpen, setIsQuitDialogOpen] = useState(false);
  const [quitError, setQuitError] = useState("");
  const isDirtyRef = useRef(false);
  const currentPageRef = useRef(currentPage);
  const isQuitDialogOpenRef = useRef(false);
  const isDialogOpenRef = useRef(false);
  const isListDialogOpenRef = useRef(false);
  const allowQuitRef = useRef(false);
  const trayQuitRef = useRef(false);

  const onListDialogOpenChange = useCallback((isOpen: boolean) => {
    isListDialogOpenRef.current = isOpen;
  }, []);

  useEffect(() => {
    isDirtyRef.current = isDirty;
    currentPageRef.current = currentPage;
    isQuitDialogOpenRef.current = isQuitDialogOpen;
    isDialogOpenRef.current = isQuitDialogOpen || hasPendingAction;
  }, [currentPage, isDirty, isQuitDialogOpen, hasPendingAction]);

  // ページ切替直後は切替先がまだ描画されていないことがあるため、
  // 描画後のフレームでフォーカスします（同期的に呼ぶと届きません）。
  useEffect(() => {
    if (isQuitDialogOpen) return;
    const frame = requestAnimationFrame(() => {
      if (currentPage === "memo") {
        // 一覧検索引き継ぎで検索欄へフォーカスする経路を壊さないよう、
        // 検索欄が開いている間はエディタへ移しません。
        if (!isSearchOpen) editor.current?.focus();
      } else {
        document.getElementById("note-list-panel")?.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [currentPage, isQuitDialogOpen, isSearchOpen, editor]);

  useEffect(() => {
    if (!isTauri()) return;

    const appWindow = getCurrentWindow();
    let disposed = false;
    let unlistenFocus: (() => void) | undefined;
    let unlistenClose: (() => void) | undefined;
    let unlistenTrayQuit: (() => void) | undefined;
    let unlistenWindowShown: (() => void) | undefined;

    function focusCurrentPage() {
      requestAnimationFrame(() => {
        if (isQuitDialogOpenRef.current) return;
        if (currentPageRef.current === "memo") {
          editor.current?.focus();
        } else {
          document.getElementById("note-list-panel")?.focus();
        }
      });
    }

    function focusShownWindow() {
      focusCurrentPage();
    }

    void listen("window-shown", focusShownWindow).then((stopListening) => {
      if (disposed) stopListening();
      else unlistenWindowShown = stopListening;
    });

    void appWindow.isFocused().then((focused) => {
      if (focused) focusCurrentPage();
    });

    void listen("tray-quit-request", () => {
      trayQuitRef.current = true;
      void appWindow.show();
      void appWindow.setFocus();
      if (isDirtyRef.current) {
        setQuitError("");
        setIsQuitDialogOpen(true);
      } else {
        void exitApp().catch((error: unknown) => {
          setQuitError(getErrorMessage(error, "アプリを終了できませんでした。"));
          setIsQuitDialogOpen(true);
        });
      }
    }).then((stopListening) => {
      if (disposed) stopListening();
      else unlistenTrayQuit = stopListening;
    });

    void appWindow
      .onFocusChanged(({ payload: focused }) => {
        if (!focused) {
          void appWindow.hide();
          return;
        }
        focusCurrentPage();
      })
      .then((stopListening) => {
        if (disposed) stopListening();
        else unlistenFocus = stopListening;
      });

    void appWindow
      .onCloseRequested((event) => {
        if (allowQuitRef.current || !isDirtyRef.current) return;
        event.preventDefault();
        setQuitError("");
        setIsQuitDialogOpen(true);
      })
      .then((stopListening) => {
        if (disposed) stopListening();
        else unlistenClose = stopListening;
      });

    return () => {
      disposed = true;
      unlistenFocus?.();
      unlistenClose?.();
      unlistenTrayQuit?.();
      unlistenWindowShown?.();
    };
  }, [editor]);

  /** 未保存のメモを保存してからアプリを閉じます。 */
  async function saveAndQuit() {
    setQuitError("");
    if (!(await saveMemo())) {
      setQuitError("保存失敗");
      return;
    }
    await closeApp();
  }

  /** 未保存内容を破棄してアプリを閉じます。 */
  async function discardAndQuit() {
    setQuitError("");
    await closeApp();
  }

  async function closeApp() {
    const installResult = await installIfPending();
    if (installResult.attempted) {
      if (installResult.error) setQuitError(installResult.error);
      return;
    }
    if (trayQuitRef.current) {
      try {
        await exitApp();
      } catch (error) {
        setQuitError(getErrorMessage(error, "アプリを終了できませんでした。"));
      }
      return;
    }
    allowQuitRef.current = true;
    try {
      await getCurrentWindow().close();
    } catch (error) {
      allowQuitRef.current = false;
      setQuitError(getErrorMessage(error, "アプリを終了できませんでした。"));
    }
  }

  function cancelQuit() {
    cancelPendingInstall();
    trayQuitRef.current = false;
    setIsQuitDialogOpen(false);
    setQuitError("");
  }

  /** 「更新する」が押されたとき、未保存確認を挟んでアップデート適用へ進みます。 */
  async function installUpdate() {
    const result = await prepareInstall(isDirty);
    if (result === "needs-confirmation") {
      setQuitError("");
      setIsQuitDialogOpen(true);
    } else if (result === "ready") {
      await closeApp();
    }
  }

  return {
    isQuitDialogOpen,
    quitError,
    isDialogOpenRef,
    isListDialogOpenRef,
    onListDialogOpenChange,
    saveAndQuit,
    discardAndQuit,
    cancelQuit,
    installUpdate,
  };
}
