// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useKeyboardShortcuts } from "./useKeyboardShortcuts";

function setup(
  currentPage: "memo" | "list",
  onSearchKeyDown: (event: KeyboardEvent) => boolean = () => false,
  focusMemoSurface: () => void = () => {},
  isDialogOpen = false,
  save: () => void = () => {},
) {
  return renderHook(() =>
    useKeyboardShortcuts({
      currentPage,
      isDialogOpenRef: { current: isDialogOpen },
      isListDialogOpenRef: { current: false },
      onSearchKeyDown,
      focusMemoSurface,
      actions: {
        save,
        saveAsNew: () => {},
        create: () => {},
        toggleList: () => {},
        find: () => {},
        escape: () => {},
        zoomIn: () => {},
        zoomOut: () => {},
        resetZoom: () => {},
        toggleMarkdown: () => {},
      },
    }),
  );
}

function pressTab(target: HTMLElement, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("メモ画面のTabキー", () => {
  it("エディタ外ではTabを止めてエディタ／検索欄へ戻す", () => {
    const focusMemoSurface = vi.fn();
    setup("memo", () => false, focusMemoSurface);
    const sliderThumb = document.createElement("div");
    sliderThumb.setAttribute("role", "slider");
    document.body.append(sliderThumb);
    expect(pressTab(sliderThumb).defaultPrevented).toBe(true);
    expect(pressTab(sliderThumb, true).defaultPrevented).toBe(true);
    expect(pressTab(document.body).defaultPrevented).toBe(true);
    expect(focusMemoSurface).toHaveBeenCalledTimes(3);
  });

  it("エディタ内では止めず、タブ文字・インデントに任せる", () => {
    const focusMemoSurface = vi.fn();
    setup("memo", () => false, focusMemoSurface);
    const content = document.createElement("div");
    content.className = "cm-content";
    const line = document.createElement("span");
    content.append(line);
    document.body.append(content);
    expect(pressTab(line).defaultPrevented).toBe(false);
    expect(pressTab(line, true).defaultPrevented).toBe(false);
    expect(focusMemoSurface).not.toHaveBeenCalled();
  });

  it("検索バーが処理したTabはそのまま通す", () => {
    const focusMemoSurface = vi.fn();
    setup(
      "memo",
      (event) => {
        event.preventDefault();
        return true;
      },
      focusMemoSurface,
    );
    const input = document.createElement("input");
    document.body.append(input);
    expect(pressTab(input).defaultPrevented).toBe(true);
    expect(focusMemoSurface).not.toHaveBeenCalled();
  });

  it("ダイアログ表示中はTabを奪わない（トラップに任せる）", () => {
    const focusMemoSurface = vi.fn();
    setup("memo", () => false, focusMemoSurface, true);
    const button = document.createElement("button");
    document.body.append(button);
    expect(pressTab(button).defaultPrevented).toBe(false);
    expect(focusMemoSurface).not.toHaveBeenCalled();
  });

  it("リスト画面のTabは止めない（並び替えヘッダーの循環に任せる）", () => {
    const focusMemoSurface = vi.fn();
    setup("list", () => false, focusMemoSurface);
    const button = document.createElement("button");
    document.body.append(button);
    expect(pressTab(button).defaultPrevented).toBe(false);
    expect(focusMemoSurface).not.toHaveBeenCalled();
  });
});

describe("ダイアログ表示判定", () => {
  function pressCtrlS() {
    const event = new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(event);
    return event;
  }

  it("refが未更新でも開いているダイアログがあればショートカットを止める", () => {
    const save = vi.fn();
    setup(
      "memo",
      () => false,
      () => {},
      false,
      save,
    );
    document.body.innerHTML = "<dialog open></dialog>";
    expect(pressCtrlS().defaultPrevented).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it("ダイアログがなければショートカットが働く", () => {
    const save = vi.fn();
    setup(
      "memo",
      () => false,
      () => {},
      false,
      save,
    );
    expect(pressCtrlS().defaultPrevented).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("通常の打鍵ではDOM検索をしない", () => {
    setup("memo");
    const querySelector = vi.spyOn(document, "querySelector");
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }),
    );
    expect(querySelector).not.toHaveBeenCalled();
    querySelector.mockRestore();
  });
});
