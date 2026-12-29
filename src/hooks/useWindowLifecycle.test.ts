// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useWindowLifecycle } from "./useWindowLifecycle";

function setup(currentPage: "memo" | "list", isSearchOpen: boolean, hasPendingAction = false) {
  const editor = {
    current: {
      focus: vi.fn(),
      getValue: () => "",
      replaceRange: () => true,
      replaceRanges: () => true,
      undo: () => true,
      refresh: () => {},
    },
  };
  const props = {
    editor,
    currentPage,
    isSearchOpen,
    focusSearchInput: vi.fn(() => isSearchOpen),
    isDirty: false,
    hasPendingAction,
    saveMemo: async () => true,
    prepareInstall: async () => "none" as const,
    installIfPending: async () => ({ attempted: false, error: null }),
    cancelPendingInstall: () => {},
  };
  const view = renderHook((p: typeof props) => useWindowLifecycle(p), { initialProps: props });
  return { editor, props, view };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("useWindowLifecycleのページ切替フォーカス", () => {
  it("リストからメモ画面へ戻ったら描画後にエディタへフォーカスする", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});

    const { editor, props, view } = setup("list", false);
    // リスト表示中はエディタへフォーカスしません。
    frames.splice(0).forEach((callback) => callback(0));
    expect(editor.current.focus).not.toHaveBeenCalled();

    view.rerender({ ...props, currentPage: "memo" });
    // 切替直後（描画前）ではなく、次のフレームで当てます。
    expect(editor.current.focus).not.toHaveBeenCalled();
    frames.splice(0).forEach((callback) => callback(0));
    expect(editor.current.focus).toHaveBeenCalledTimes(1);
  });

  it("検索欄が開いている間はエディタでなく検索欄へフォーカスする", () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});

    const { editor, props } = setup("memo", true);
    expect(props.focusSearchInput).toHaveBeenCalled();
    expect(editor.current.focus).not.toHaveBeenCalled();
  });

  it("未保存確認ダイアログ表示中はフォーカスを奪わない", () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});

    const { editor } = setup("memo", false, true);
    expect(editor.current.focus).not.toHaveBeenCalled();
  });
});
