// @vitest-environment jsdom
import { createRef } from "react";
import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import MemoEditor, { type MemoEditorHandle } from "./MemoEditor";

// jsdomにはCodeMirrorの計測に必要なAPIがないため、空の結果を返す代用品を置きます。
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () =>
  ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }) as DOMRect;

describe("MemoEditor", () => {
  it("範囲置換とundoができ、検索ハイライトが付く", () => {
    const ref = createRef<MemoEditorHandle>();
    const onChange = vi.fn();
    const { container } = render(
      <MemoEditor
        ref={ref}
        value="牛乳を買う"
        onChange={onChange}
        placeholder="メモ"
        searchMatches={[{ start: 0, end: 2 }]}
        activeSearchMatchIndex={0}
        markdown={false}
      />,
    );

    expect(container.querySelector(".memo-search-highlight-active")?.textContent).toBe("牛乳");

    act(() => {
      ref.current?.replaceRange(0, 2, "卵");
    });
    expect(ref.current?.getValue()).toBe("卵を買う");
    expect(onChange).toHaveBeenLastCalledWith("卵を買う");

    act(() => {
      ref.current?.undo();
    });
    expect(ref.current?.getValue()).toBe("牛乳を買う");
  });

  it("外部から値が変わったらundoで前の内容へ戻れない", () => {
    const ref = createRef<MemoEditorHandle>();
    const { rerender } = render(
      <MemoEditor
        ref={ref}
        value="前のメモ"
        onChange={() => {}}
        placeholder="メモ"
        searchMatches={[]}
        activeSearchMatchIndex={0}
        markdown={false}
      />,
    );
    rerender(
      <MemoEditor
        ref={ref}
        value="次のメモ"
        onChange={() => {}}
        placeholder="メモ"
        searchMatches={[]}
        activeSearchMatchIndex={0}
        markdown={false}
      />,
    );
    act(() => {
      ref.current?.undo();
    });
    expect(ref.current?.getValue()).toBe("次のメモ");
  });

  it("値が差し替わっても検索ハイライトが付け直される", () => {
    // 一覧検索からメモを開く場面の再現です。本文の差し替えで
    // エディタ状態が作り直されても、ハイライトが残らなければいけません。
    const ref = createRef<MemoEditorHandle>();
    const { container, rerender } = render(
      <MemoEditor
        ref={ref}
        value="前のメモ"
        onChange={() => {}}
        placeholder="メモ"
        searchMatches={[]}
        activeSearchMatchIndex={0}
        markdown={false}
      />,
    );
    rerender(
      <MemoEditor
        ref={ref}
        value="牛乳を買う"
        onChange={() => {}}
        placeholder="メモ"
        searchMatches={[{ start: 0, end: 2 }]}
        activeSearchMatchIndex={0}
        markdown={false}
      />,
    );
    expect(container.querySelector(".memo-search-highlight-active")?.textContent).toBe("牛乳");
  });

  it("Ctrl+Shift+Zでredoできる", () => {
    const ref = createRef<MemoEditorHandle>();
    const { container } = render(
      <MemoEditor
        ref={ref}
        value="牛乳を買う"
        onChange={() => {}}
        placeholder="メモ"
        searchMatches={[]}
        activeSearchMatchIndex={0}
        markdown={false}
      />,
    );
    act(() => {
      ref.current?.replaceRange(0, 2, "卵");
    });
    act(() => {
      ref.current?.undo();
    });
    expect(ref.current?.getValue()).toBe("牛乳を買う");

    const content = container.querySelector(".cm-content");
    const event = new KeyboardEvent("keydown", {
      key: "Z",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    // CodeMirrorはShift付き文字キーをkeyCodeから判定します。
    Object.defineProperty(event, "keyCode", { value: 90 });
    act(() => {
      content?.dispatchEvent(event);
    });
    expect(ref.current?.getValue()).toBe("卵を買う");
  });

  it("markdown有効時はチェックボックスが表示され、クリックで切り替わる", () => {
    const ref = createRef<MemoEditorHandle>();
    const onChange = vi.fn();
    const { container } = render(
      <MemoEditor
        ref={ref}
        value={"# 見出し\n- [ ] 未完\n本文"}
        onChange={onChange}
        placeholder="メモ"
        searchMatches={[]}
        activeSearchMatchIndex={0}
        markdown={true}
      />,
    );

    const checkbox = container.querySelector<HTMLInputElement>(".memo-md-checkbox");
    expect(checkbox).not.toBeNull();
    expect(checkbox?.checked).toBe(false);

    act(() => {
      checkbox?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    });
    expect(ref.current?.getValue()).toBe("# 見出し\n- [x] 未完\n本文");
    expect(onChange).toHaveBeenLastCalledWith("# 見出し\n- [x] 未完\n本文");
  });

  it("markdown無効時は記号がそのまま表示される", () => {
    const { container } = render(
      <MemoEditor
        value={"# 見出し\n- [ ] 未完"}
        onChange={() => {}}
        placeholder="メモ"
        searchMatches={[]}
        activeSearchMatchIndex={0}
        markdown={false}
      />,
    );
    expect(container.querySelector(".memo-md-checkbox")).toBeNull();
    expect(container.querySelector(".cm-content")?.textContent).toContain("# 見出し");
  });
});
