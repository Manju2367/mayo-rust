// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useKeyboardShortcuts } from "./useKeyboardShortcuts";

function setup(
  currentPage: "memo" | "list",
  onSearchKeyDown: (event: KeyboardEvent) => boolean = () => false,
) {
  return renderHook(() =>
    useKeyboardShortcuts({
      currentPage,
      isDialogOpenRef: { current: false },
      isListDialogOpenRef: { current: false },
      onSearchKeyDown,
      actions: {
        save: () => {},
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
  it("エディタ外ではTabでフォーカスが移らないよう止める", () => {
    setup("memo");
    const sliderThumb = document.createElement("div");
    sliderThumb.setAttribute("role", "slider");
    document.body.append(sliderThumb);
    expect(pressTab(sliderThumb).defaultPrevented).toBe(true);
    expect(pressTab(sliderThumb, true).defaultPrevented).toBe(true);
    expect(pressTab(document.body).defaultPrevented).toBe(true);
  });

  it("エディタ内では止めず、タブ文字・インデントに任せる", () => {
    setup("memo");
    const content = document.createElement("div");
    content.className = "cm-content";
    const line = document.createElement("span");
    content.append(line);
    document.body.append(content);
    expect(pressTab(line).defaultPrevented).toBe(false);
  });

  it("検索バーが処理したTabはそのまま通す", () => {
    setup("memo", (event) => {
      event.preventDefault();
      return true;
    });
    const input = document.createElement("input");
    document.body.append(input);
    expect(pressTab(input).defaultPrevented).toBe(true);
  });

  it("リスト画面のTabは止めない（並び替えヘッダーの循環に任せる）", () => {
    setup("list");
    const button = document.createElement("button");
    document.body.append(button);
    expect(pressTab(button).defaultPrevented).toBe(false);
  });
});
