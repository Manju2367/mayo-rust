// @vitest-environment jsdom
import { createRef } from "react";
import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import MemoEditor, { type MemoEditorHandle } from "./MemoEditor";
import { findLinkUrlAtEvent } from "./markdownLink";
import { openUrl } from "@tauri-apps/plugin-opener";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));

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

  it("一致なしが続く間は値が変わってもハイライトのdispatchをしない", () => {
    const dispatch = vi.spyOn(EditorView.prototype, "dispatch");
    try {
      const { container, rerender } = render(
        <MemoEditor
          value="前のメモ"
          onChange={() => {}}
          placeholder="メモ"
          searchMatches={[]}
          activeSearchMatchIndex={0}
          markdown={false}
        />,
      );
      dispatch.mockClear();
      // 打鍵やメモ切替で値だけ変わっても、空の装飾を当て直しません。
      rerender(
        <MemoEditor
          value="次のメモ"
          onChange={() => {}}
          placeholder="メモ"
          searchMatches={[]}
          activeSearchMatchIndex={0}
          markdown={false}
        />,
      );
      expect(dispatch).not.toHaveBeenCalled();

      // 一致が現れたら付け、消えたら一度だけdispatchして消します。
      rerender(
        <MemoEditor
          value="牛乳を買う"
          onChange={() => {}}
          placeholder="メモ"
          searchMatches={[{ start: 0, end: 2 }]}
          activeSearchMatchIndex={0}
          markdown={false}
        />,
      );
      expect(container.querySelector(".memo-search-highlight-active")?.textContent).toBe("牛乳");
      rerender(
        <MemoEditor
          value="牛乳を買う"
          onChange={() => {}}
          placeholder="メモ"
          searchMatches={[]}
          activeSearchMatchIndex={0}
          markdown={false}
        />,
      );
      expect(container.querySelector(".memo-search-highlight")).toBeNull();
    } finally {
      dispatch.mockRestore();
    }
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

  it("チェックボックスのクリック完了後も表示状態とテキストが一致する", () => {
    const ref = createRef<MemoEditorHandle>();
    const { container } = render(
      <MemoEditor
        ref={ref}
        value={"本文\n- [ ] 未完\n- [x] 完了\n- [] 空括弧"}
        onChange={() => {}}
        placeholder="メモ"
        searchMatches={[]}
        activeSearchMatchIndex={0}
        markdown={true}
      />,
    );

    // 上の行に文字が増えて位置がずれた後でも、正しい項目を切り替えます。
    act(() => {
      ref.current?.replaceRange(0, 0, "追加の行\n");
    });

    const clickCheckbox = (index: number) => {
      const checkbox = container.querySelectorAll<HTMLInputElement>(".memo-md-checkbox")[index];
      act(() => {
        // 実機のクリックは mousedown → mouseup → click の順で届き、
        // click の標準動作でもチェック状態が切り替わります。
        checkbox.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
        checkbox.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
        checkbox.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      return container.querySelectorAll<HTMLInputElement>(".memo-md-checkbox")[index];
    };

    // 未チェック → チェック済み: チェックマークと打ち消しが両方付きます。
    expect(clickCheckbox(0)?.checked).toBe(true);
    expect(ref.current?.getValue()).toContain("- [x] 未完");
    expect(container.querySelectorAll(".memo-md-task-done")).toHaveLength(2);

    // チェック済み → 未チェック: 両方外れます。
    expect(clickCheckbox(0)?.checked).toBe(false);
    expect(ref.current?.getValue()).toContain("- [ ] 未完");
    expect(container.querySelectorAll(".memo-md-task-done")).toHaveLength(1);

    // 初期状態がチェック済みの項目も同じです。
    expect(clickCheckbox(1)?.checked).toBe(false);
    expect(ref.current?.getValue()).toContain("- [ ] 完了");
    expect(container.querySelectorAll(".memo-md-task-done")).toHaveLength(0);

    // - [] 形式もクリック完了後に一致します。
    expect(clickCheckbox(2)?.checked).toBe(true);
    expect(ref.current?.getValue()).toContain("- [x] 空括弧");
    expect(container.querySelectorAll(".memo-md-task-done")).toHaveLength(1);
  });

  it("検索ハイライトがインラインコードやリンクの装飾を分割しない", () => {
    const { container } = render(
      <MemoEditor
        value={"前置き\n`abcdef`と[リンク文字](https://example.com)"}
        onChange={() => {}}
        placeholder="メモ"
        searchMatches={[
          { start: 6, end: 8 },
          { start: 15, end: 17 },
        ]}
        activeSearchMatchIndex={0}
        markdown={true}
      />,
    );

    const code = container.querySelectorAll(".memo-md-code");
    expect(code).toHaveLength(1);
    expect(code[0].textContent).toBe("abcdef");
    expect(code[0].querySelector(".memo-search-highlight")?.textContent).toBe("bc");

    const link = container.querySelectorAll(".memo-md-link");
    expect(link).toHaveLength(1);
    expect(link[0].textContent).toBe("リンク文字");
    expect(link[0].querySelector(".memo-search-highlight")?.textContent).toBe("ンク");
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
  it("MarkdownリンクのCtrl+クリックで開き、ホバーでURLを通知する", () => {
    const onHoverLinkUrl = vi.fn();
    const { container } = render(
      <MemoEditor
        // カーソル（先頭）がリンクの外にあり、Markdown記号が隠れた状態で確認します。
        value={"本文です\n[公式](https://example.com/path) と https://example.org/raw"}
        onChange={() => {}}
        placeholder="メモ"
        searchMatches={[]}
        activeSearchMatchIndex={0}
        markdown={true}
        onHoverLinkUrl={onHoverLinkUrl}
      />,
    );
    const links = container.querySelectorAll(".memo-md-link");
    expect(links.length).toBe(2);
    // 記号が隠れて表示テキストだけが見え、URLは要素のdata属性にあります。
    expect(links[0].textContent).toBe("公式");
    expect(links[0].getAttribute("data-link-url")).toBe("https://example.com/path");
    expect(links[1].getAttribute("data-link-url")).toBe("https://example.org/raw");
    const editor = container.querySelector(".cm-editor");

    // 位置変換がリンク外に着地しても、要素のdata属性からURLが取れます。
    // 実機では記号が隠れたMarkdownリンクでこの着地が起きていました。
    const doc = "本文です\n[公式](https://example.com/path) と https://example.org/raw";
    const fakeView = {
      dom: editor,
      state: EditorState.create({ doc }),
      posAtDOM: () => doc.length,
      posAtCoords: () => null,
    } as unknown as EditorView;
    const event = new MouseEvent("mousemove", { bubbles: true });
    Object.defineProperty(event, "target", { value: links[0] });
    expect(findLinkUrlAtEvent(fakeView, event)).toBe("https://example.com/path");

    // ホバーでURLが通知され、Ctrlなしではポインターになりません。
    act(() => {
      links[0].dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    });
    expect(onHoverLinkUrl).toHaveBeenLastCalledWith("https://example.com/path");
    expect(editor?.classList.contains("memo-link-pointer")).toBe(false);

    // Ctrlを押すとポインターになり、離すと戻ります。
    act(() => {
      links[0].dispatchEvent(new MouseEvent("mousemove", { bubbles: true, ctrlKey: true }));
    });
    expect(editor?.classList.contains("memo-link-pointer")).toBe(true);
    act(() => {
      container
        .querySelector(".cm-content")
        ?.dispatchEvent(new KeyboardEvent("keyup", { key: "Control", bubbles: true }));
    });
    expect(editor?.classList.contains("memo-link-pointer")).toBe(false);

    // Ctrl+クリックでMarkdownリンクも裸URLも開きます。
    act(() => {
      links[0].dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true, ctrlKey: true }),
      );
    });
    expect(openUrl).toHaveBeenCalledWith("https://example.com/path");
    act(() => {
      links[1].dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true, ctrlKey: true }),
      );
    });
    expect(openUrl).toHaveBeenCalledWith("https://example.org/raw");

    // 裸URLのホバーでもURLが通知されます。
    act(() => {
      links[1].dispatchEvent(new MouseEvent("mousemove", { bubbles: true, ctrlKey: true }));
    });
    expect(onHoverLinkUrl).toHaveBeenLastCalledWith("https://example.org/raw");
    expect(editor?.classList.contains("memo-link-pointer")).toBe(true);

    // エディタから離れたらホバー通知が消えます。
    act(() => {
      container
        .querySelector(".cm-content")
        ?.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
    });
    expect(onHoverLinkUrl).toHaveBeenLastCalledWith(null);
  });

  it("山括弧URLとwww裸URLはホバー・クリックでき、参照リンク定義はリンクにならない", () => {
    const onHoverLinkUrl = vi.fn();
    const { container } = render(
      <MemoEditor
        value={
          "本文です\n[公式](<https://example.com>) と www.example.org\n\n[id]: https://example.net"
        }
        onChange={() => {}}
        placeholder="メモ"
        searchMatches={[]}
        activeSearchMatchIndex={0}
        markdown={true}
        onHoverLinkUrl={onHoverLinkUrl}
      />,
    );
    const links = container.querySelectorAll(".memo-md-link");
    expect(links.length).toBe(2);
    expect(links[0].getAttribute("data-link-url")).toBe("https://example.com");
    expect(links[1].getAttribute("data-link-url")).toBe("https://www.example.org");

    act(() => {
      links[1].dispatchEvent(new MouseEvent("mousemove", { bubbles: true, ctrlKey: true }));
    });
    expect(onHoverLinkUrl).toHaveBeenLastCalledWith("https://www.example.org");
    act(() => {
      links[1].dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true, ctrlKey: true }),
      );
    });
    expect(openUrl).toHaveBeenCalledWith("https://www.example.org");
  });

  it("編集中はアクティブ一致へスクロールし戻さず、アクティブが変わったときだけスクロールする", () => {
    const scrollIntoView = vi.spyOn(EditorView, "scrollIntoView");
    try {
      const { rerender } = render(
        <MemoEditor
          value="牛乳と牛乳"
          onChange={() => {}}
          placeholder="メモ"
          searchMatches={[
            { start: 0, end: 2 },
            { start: 3, end: 5 },
          ]}
          activeSearchMatchIndex={0}
          markdown={false}
        />,
      );
      // 一致が現れた直後はアクティブ一致へスクロールします。
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      scrollIntoView.mockClear();

      // 別の場所を編集して一致位置がずれても、アクティブが同じなら引き戻しません。
      rerender(
        <MemoEditor
          value="前置き牛乳と牛乳"
          onChange={() => {}}
          placeholder="メモ"
          searchMatches={[
            { start: 3, end: 5 },
            { start: 6, end: 8 },
          ]}
          activeSearchMatchIndex={0}
          markdown={false}
        />,
      );
      expect(scrollIntoView).not.toHaveBeenCalled();

      // 次の一致へ移ったらスクロールします。
      rerender(
        <MemoEditor
          value="前置き牛乳と牛乳"
          onChange={() => {}}
          placeholder="メモ"
          searchMatches={[
            { start: 3, end: 5 },
            { start: 6, end: 8 },
          ]}
          activeSearchMatchIndex={1}
          markdown={false}
        />,
      );
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    } finally {
      scrollIntoView.mockRestore();
    }
  });

  it("複数範囲の置換は1回のundoで戻り、無関係な番号リストを振り直さない", () => {
    const ref = createRef<MemoEditorHandle>();
    render(
      <MemoEditor
        ref={ref}
        value={"牛乳\n1. a\n3. b\n牛乳"}
        onChange={() => {}}
        placeholder="メモ"
        searchMatches={[]}
        activeSearchMatchIndex={0}
        markdown={true}
      />,
    );
    act(() => {
      ref.current?.replaceRanges([
        { start: 0, end: 2, text: "卵" },
        { start: 13, end: 15, text: "卵" },
      ]);
    });
    // 意図的に不揃いな番号（1. の次が 3.）はそのまま残ります。
    expect(ref.current?.getValue()).toBe("卵\n1. a\n3. b\n卵");
    act(() => {
      ref.current?.undo();
    });
    expect(ref.current?.getValue()).toBe("牛乳\n1. a\n3. b\n牛乳");
  });

  it("通常行のShift+Tabはインデントを戻し、タブ文字を入れない", () => {
    const ref = createRef<MemoEditorHandle>();
    const { container, rerender } = render(
      <MemoEditor
        ref={ref}
        value="    本文"
        onChange={() => {}}
        placeholder="メモ"
        searchMatches={[]}
        activeSearchMatchIndex={0}
        markdown={false}
      />,
    );
    const pressShiftTab = () => {
      const event = new KeyboardEvent("keydown", {
        key: "Tab",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        container.querySelector(".cm-content")?.dispatchEvent(event);
      });
    };
    // 1段は2スペースなので、4スペースは2回で戻ります。
    pressShiftTab();
    expect(ref.current?.getValue()).toBe("  本文");
    pressShiftTab();
    expect(ref.current?.getValue()).toBe("本文");
    // インデントがなければ何も入りません。
    pressShiftTab();
    expect(ref.current?.getValue()).toBe("本文");

    rerender(
      <MemoEditor
        ref={ref}
        value={"\t本文"}
        onChange={() => {}}
        placeholder="メモ"
        searchMatches={[]}
        activeSearchMatchIndex={0}
        markdown={false}
      />,
    );
    pressShiftTab();
    expect(ref.current?.getValue()).toBe("本文");
  });
});
