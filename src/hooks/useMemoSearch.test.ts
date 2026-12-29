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
      replaceRanges: (_ranges: { start: number; end: number; text: string }[]) => true,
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
    const replaced: { start: number; end: number; text: string }[][] = [];
    const editor = {
      current: {
        focus: () => {},
        getValue: () => "**牛乳**と牛乳",
        replaceRange: (_start: number, _end: number, _text: string) => true,
        replaceRanges: (ranges: { start: number; end: number; text: string }[]) => {
          replaced.push(ranges);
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
    // 全文置換ではなく、一致範囲だけを1回で置き換えます。
    expect(replaced).toEqual([
      [
        { start: 2, end: 4, text: "卵" },
        { start: 7, end: 9, text: "卵" },
      ],
    ]);
  });
});

describe("useMemoSearchのTabキー", () => {
  it("検索バーの外にフォーカスがあるときはTabを奪わない", () => {
    const { result } = setup("牛乳を買う");
    act(() => result.current.openSearch());
    const input = document.createElement("input");
    document.body.append(input);
    result.current.refs.searchInput.current = input;
    const event = new KeyboardEvent("keydown", { key: "Tab", cancelable: true });
    // フォーカスは検索バーの外（エディタ想定）にあるため、処理しません。
    expect(result.current.handleSearchKeyDown(event)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    input.remove();
  });

  it("検索バー内にフォーカスがあるときは循環させる", () => {
    const { result } = setup("牛乳を買う");
    act(() => result.current.openSearch());
    const input = document.createElement("input");
    const button = document.createElement("button");
    document.body.append(input, button);
    result.current.refs.searchInput.current = input;
    result.current.refs.previousMatchButton.current = button;
    input.focus();
    const event = new KeyboardEvent("keydown", { key: "Tab", cancelable: true });
    expect(result.current.handleSearchKeyDown(event)).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(button);
    input.remove();
    button.remove();
  });

  it("検索表示中だけ検索欄へフォーカスを戻せる", () => {
    const { result } = setup("牛乳を買う");
    const input = document.createElement("input");
    document.body.append(input);
    result.current.refs.searchInput.current = input;
    expect(result.current.focusSearchInput()).toBe(false);
    expect(document.activeElement).not.toBe(input);
    act(() => result.current.openSearch());
    expect(result.current.focusSearchInput()).toBe(true);
    expect(document.activeElement).toBe(input);
    input.remove();
  });
});
