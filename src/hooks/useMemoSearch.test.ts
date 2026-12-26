// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useMemoSearch } from "./useMemoSearch";

function setup(memo: string, isMarkdown = false) {
  const editor = {
    current: {
      focus: () => {},
      getValue: () => memo,
      replaceRange: (_start: number, _end: number, _text: string) => true,
      undo: () => true,
      refresh: () => {},
    },
  };
  return renderHook(() => useMemoSearch(memo, isMarkdown, { editor }));
}

describe("useMemoSearchの一覧検索からの引き継ぎ", () => {
  it("本文に一致する最初の語で検索バーを開く", () => {
    const { result } = setup("買い物メモ\n牛乳を買う");
    act(() => result.current.openSearchWithQuery("買い物　牛乳", "買い物メモ\n牛乳を買う", false));
    // 「買い物」も本文にあるため最初の語が使われます。
    expect(result.current.isSearchOpen).toBe(true);
    expect(result.current.searchQuery).toBe("買い物");
  });

  it("タイトルだけに一致する語は飛ばす", () => {
    const { result } = setup("牛乳を買う");
    act(() => result.current.openSearchWithQuery("買い物 牛乳", "牛乳を買う", false));
    expect(result.current.searchQuery).toBe("牛乳");
  });

  it("本文に一致する語がなければ開かない", () => {
    const { result } = setup("本文");
    act(() => result.current.openSearchWithQuery("買い物", "本文", false));
    expect(result.current.isSearchOpen).toBe(false);
  });
});

describe("useMemoSearchのMarkdown検索", () => {
  it("隠れた記号だけに一致する語では引き継ぎで開かない", () => {
    const { result } = setup("# 買い物", true);
    act(() => result.current.openSearchWithQuery("#", "# 買い物", true));
    expect(result.current.isSearchOpen).toBe(false);
  });

  it("すべて置換しても隠れた記号を壊さない", () => {
    const replaced: string[] = [];
    const editor = {
      current: {
        focus: () => {},
        getValue: () => "**牛乳**と牛乳",
        replaceRange: (_start: number, _end: number, text: string) => {
          replaced.push(text);
          return true;
        },
        undo: () => true,
        refresh: () => {},
      },
    };
    const { result } = renderHook(() => useMemoSearch("**牛乳**と牛乳", true, { editor }));
    act(() => result.current.changeSearchQuery("牛乳"));
    act(() => result.current.setReplaceText("卵"));
    act(() => result.current.replaceAllMatches());
    expect(replaced).toEqual(["**卵**と卵"]);
  });
});
