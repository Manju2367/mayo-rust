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
      <MemoEditor ref={ref} value="牛乳を買う" onChange={onChange} placeholder="メモ" />,
    );

    act(() => {
      ref.current?.setSearchHighlights([{ start: 0, end: 2 }], 0);
    });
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
      <MemoEditor ref={ref} value="前のメモ" onChange={() => {}} placeholder="メモ" />,
    );
    rerender(<MemoEditor ref={ref} value="次のメモ" onChange={() => {}} placeholder="メモ" />);
    act(() => {
      ref.current?.undo();
    });
    expect(ref.current?.getValue()).toBe("次のメモ");
  });
});
