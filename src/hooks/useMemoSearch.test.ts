// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useMemoSearch } from "./useMemoSearch";

// jsdomにはResizeObserverがないため、ハイライト位置合わせ用に代用品を置きます。
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

function setup(memo: string) {
  const refs = {
    memoInput: { current: document.createElement("textarea") },
    memoEditor: { current: document.createElement("div") },
    highlightLayer: { current: document.createElement("div") },
    fontScale: 100,
  };
  return renderHook(() => useMemoSearch(memo, refs));
}

describe("useMemoSearchの一覧検索からの引き継ぎ", () => {
  it("本文に一致する最初の語で検索バーを開く", () => {
    const { result } = setup("買い物メモ\n牛乳を買う");
    act(() => result.current.openSearchWithQuery("買い物　牛乳", "買い物メモ\n牛乳を買う"));
    // 「買い物」も本文にあるため最初の語が使われます。
    expect(result.current.isSearchOpen).toBe(true);
    expect(result.current.searchQuery).toBe("買い物");
  });

  it("タイトルだけに一致する語は飛ばす", () => {
    const { result } = setup("牛乳を買う");
    act(() => result.current.openSearchWithQuery("買い物 牛乳", "牛乳を買う"));
    expect(result.current.searchQuery).toBe("牛乳");
  });

  it("本文に一致する語がなければ開かない", () => {
    const { result } = setup("本文");
    act(() => result.current.openSearchWithQuery("買い物", "本文"));
    expect(result.current.isSearchOpen).toBe(false);
  });
});
