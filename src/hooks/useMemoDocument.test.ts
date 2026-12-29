// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveNote, saveNoteAsNew } from "../api";
import { useMemoDocument } from "./useMemoDocument";

const showToast = vi.fn();

vi.mock("../api", () => ({
  saveNote: vi.fn(),
  saveNoteAsNew: vi.fn(),
}));

vi.mock("@astryxdesign/core/Toast", () => ({
  useToast: () => showToast,
}));

const saveNoteMock = vi.mocked(saveNote);
const saveNoteAsNewMock = vi.mocked(saveNoteAsNew);

/** 外から解決タイミングを制御できるPromiseを作ります。 */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup() {
  const editorValue = { current: "" };
  const editor = {
    current: {
      focus: vi.fn(),
      getValue: () => editorValue.current,
      replaceRange: () => true,
      replaceRanges: () => true,
      undo: () => true,
      refresh: () => {},
    },
  };
  const onShowMemo = vi.fn();
  const onOpenNote = vi.fn((): boolean | void => undefined);
  const { result } = renderHook(() => useMemoDocument({ editor, onShowMemo, onOpenNote }));
  return { result, editor, editorValue, onShowMemo, onOpenNote };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useMemoDocumentの保存", () => {
  it("保存に成功するとファイル名が付き、未保存でなくなる", async () => {
    saveNoteMock.mockResolvedValue("買い物.txt");
    const { result, editorValue } = setup();

    act(() => result.current.setMemo("買い物\n牛乳"));
    editorValue.current = "買い物\n牛乳";
    expect(result.current.isDirty).toBe(true);

    let saved = false;
    await act(async () => {
      saved = await result.current.saveMemo();
    });

    expect(saved).toBe(true);
    expect(result.current.filename).toBe("買い物.txt");
    expect(result.current.isDirty).toBe(false);
    expect(result.current.isSaving).toBe(false);
  });

  it("保存中の二重保存は実行されない", async () => {
    const pending = deferred<string>();
    saveNoteMock.mockReturnValue(pending.promise);
    const { result } = setup();

    act(() => result.current.setMemo("メモ"));
    let first!: Promise<boolean>;
    act(() => {
      first = result.current.saveMemo();
    });
    expect(result.current.isSaving).toBe(true);

    let second = true;
    await act(async () => {
      second = await result.current.saveMemo();
    });
    expect(second).toBe(false);
    expect(saveNoteMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve("メモ.txt");
      await first;
    });
    expect(result.current.isSaving).toBe(false);
  });

  it("保存中は別のメモを開けない", async () => {
    const pending = deferred<string>();
    saveNoteMock.mockReturnValue(pending.promise);
    const { result } = setup();

    act(() => result.current.setMemo("編集中"));
    let saving!: Promise<boolean>;
    act(() => {
      saving = result.current.saveMemo();
    });

    act(() => {
      result.current.requestOpenNote({ filename: "別.txt", content: "別の内容" });
      result.current.requestNewMemo();
    });
    expect(result.current.memo).toBe("編集中");
    expect(result.current.pendingAction).toBeNull();

    await act(async () => {
      pending.resolve("編集中.txt");
      await saving;
    });
    expect(result.current.filename).toBe("編集中.txt");
  });

  it("保存中に開いていたメモが削除されたら、完了時に状態を上書きしない", async () => {
    const pending = deferred<string>();
    saveNoteMock.mockReturnValue(pending.promise);
    const { result } = setup();

    act(() => result.current.requestOpenNote({ filename: "元.txt", content: "元の内容" }));
    act(() => result.current.setMemo("書き換えた内容"));
    let saving!: Promise<boolean>;
    act(() => {
      saving = result.current.saveMemo();
    });

    act(() => result.current.handleNoteDeleted("元.txt"));
    expect(result.current.memo).toBe("");
    expect(result.current.filename).toBeNull();

    let saved = true;
    await act(async () => {
      pending.resolve("書き換えた内容.txt");
      saved = await saving;
    });
    expect(saved).toBe(false);
    expect(result.current.memo).toBe("");
    expect(result.current.filename).toBeNull();
  });

  it("保存中にタイプした分は未保存として残る", async () => {
    const pending = deferred<string>();
    saveNoteMock.mockReturnValue(pending.promise);
    const { result, editorValue } = setup();

    act(() => result.current.setMemo("保存する内容"));
    editorValue.current = "保存する内容";
    let saving!: Promise<boolean>;
    act(() => {
      saving = result.current.saveMemo();
    });

    // 保存完了前に続きをタイプした状態を再現します。
    act(() => result.current.setMemo("保存する内容と続き"));
    editorValue.current = "保存する内容と続き";

    let saved = true;
    await act(async () => {
      pending.resolve("保存する内容.txt");
      saved = await saving;
    });
    expect(saved).toBe(false);
    expect(result.current.filename).toBe("保存する内容.txt");
    expect(result.current.isDirty).toBe(true);
  });

  it("保存エラーではToastを出し、未保存のままになる", async () => {
    saveNoteMock.mockRejectedValue("書き込みに失敗しました。");
    const { result } = setup();

    act(() => result.current.setMemo("メモ"));
    let saved = true;
    await act(async () => {
      saved = await result.current.saveMemo();
    });

    expect(saved).toBe(false);
    expect(result.current.isDirty).toBe(true);
    expect(showToast).toHaveBeenCalledWith({
      type: "error",
      body: "書き込みに失敗しました。",
      uniqueID: "save-error",
    });
  });

  it("新規保存は新しいファイル名で開き直す", async () => {
    saveNoteAsNewMock.mockResolvedValue("メモ (1).txt");
    const { result, editorValue } = setup();

    act(() => result.current.requestOpenNote({ filename: "メモ.txt", content: "内容" }));
    editorValue.current = "内容";
    await act(async () => {
      await result.current.saveMemoAsNew();
    });

    expect(saveNoteAsNewMock).toHaveBeenCalledWith("内容", "メモ.txt", "txt");
    expect(result.current.filename).toBe("メモ (1).txt");
  });
});

describe("useMemoDocumentの切り替え", () => {
  it("未保存のまま新規作成しようとすると確認待ちになる", () => {
    const { result } = setup();

    act(() => result.current.setMemo("未保存"));
    act(() => result.current.requestNewMemo());
    expect(result.current.pendingAction).toEqual({ type: "new" });
    expect(result.current.memo).toBe("未保存");

    act(() => result.current.cancelPendingAction());
    expect(result.current.pendingAction).toBeNull();
    expect(result.current.memo).toBe("未保存");

    act(() => result.current.requestNewMemo());
    act(() => result.current.confirmPendingAction());
    expect(result.current.memo).toBe("");
    expect(result.current.isDirty).toBe(false);
  });

  it("未保存のまま別のメモを開こうとすると確認待ちになり、確定で開く", () => {
    const { result, onShowMemo } = setup();

    act(() => result.current.setMemo("未保存"));
    act(() => result.current.requestOpenNote({ filename: "次.txt", content: "次の内容" }));
    expect(result.current.pendingAction).toEqual({
      type: "open",
      note: { filename: "次.txt", content: "次の内容" },
    });

    act(() => result.current.confirmPendingAction());
    expect(result.current.memo).toBe("次の内容");
    expect(result.current.filename).toBe("次.txt");
    expect(result.current.isDirty).toBe(false);
    expect(onShowMemo).toHaveBeenCalled();
  });

  it("開いていないメモの削除では状態が変わらない", () => {
    const { result } = setup();

    act(() => result.current.requestOpenNote({ filename: "開いている.txt", content: "内容" }));
    act(() => result.current.handleNoteDeleted("別の.txt"));
    expect(result.current.memo).toBe("内容");
    expect(result.current.filename).toBe("開いている.txt");
  });
});

describe("useMemoDocumentの検索語引き継ぎ", () => {
  it("未保存確認をキャンセルしたら引き継がず、確認後にだけ渡す", () => {
    const { result, onOpenNote } = setup();
    act(() => result.current.setMemo("未保存の内容"));
    act(() => result.current.requestOpenNote({ filename: "次.txt", content: "牛乳" }, "牛乳"));
    expect(result.current.pendingAction?.type).toBe("open");
    act(() => result.current.cancelPendingAction());
    expect(onOpenNote).not.toHaveBeenCalled();

    act(() => result.current.requestOpenNote({ filename: "次.txt", content: "牛乳" }, "牛乳"));
    act(() => result.current.confirmPendingAction());
    expect(onOpenNote).toHaveBeenCalledWith({ filename: "次.txt", content: "牛乳" }, "牛乳");
  });
});

describe("useMemoDocumentのフォーカス", () => {
  it("リストでメモを選んだらエディタへフォーカスする", () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
    try {
      const { result, editor } = setup();
      act(() => result.current.requestOpenNote({ filename: "次.txt", content: "内容" }));
      expect(editor.current.focus).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("検索欄へフォーカスする引き継ぎ時はエディタへ移さない", () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    });
    try {
      const { result, editor, onOpenNote } = setup();
      onOpenNote.mockReturnValue(true);
      act(() => result.current.requestOpenNote({ filename: "次.txt", content: "牛乳" }, "牛乳"));
      expect(editor.current.focus).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("useMemoDocumentのMarkdown切り替え", () => {
  it(".mdメモを開くとライブ表示になり、未保存にはならない", () => {
    const { result } = setup();
    act(() => result.current.requestOpenNote({ filename: "買い物.md", content: "# 買い物" }));
    expect(result.current.isMarkdown).toBe(true);
    expect(result.current.isDirty).toBe(false);
  });

  it("切り替え自体が未保存変更になり、保存で拡張子が反映される", async () => {
    saveNoteMock.mockResolvedValue("買い物.md");
    const { result, editorValue } = setup();
    act(() => result.current.requestOpenNote({ filename: "買い物.txt", content: "買い物" }));
    editorValue.current = "買い物";

    act(() => result.current.toggleMarkdown());
    expect(result.current.isMarkdown).toBe(true);
    expect(result.current.isDirty).toBe(true);
    // ファイル名は保存するまで変わりません。
    expect(result.current.filename).toBe("買い物.txt");

    await act(async () => {
      await result.current.saveMemo();
    });
    expect(saveNoteMock).toHaveBeenCalledWith("買い物", "買い物.txt", "md");
    expect(result.current.filename).toBe("買い物.md");
    expect(result.current.isDirty).toBe(false);
  });

  it("新規メモでは切り替え自体は未保存にならない", () => {
    const { result } = setup();
    act(() => result.current.toggleMarkdown());
    expect(result.current.isMarkdown).toBe(true);
    expect(result.current.isDirty).toBe(false);
    // 切り替えただけなら、別のメモを開いても未保存確認になりません。
    act(() => result.current.requestOpenNote({ filename: "次.txt", content: "次の内容" }));
    expect(result.current.pendingAction).toBeNull();
    expect(result.current.filename).toBe("次.txt");
  });

  it("新規メモで切り替えて本文を書くと本文分だけ未保存になる", () => {
    const { result } = setup();
    act(() => result.current.toggleMarkdown());
    act(() => result.current.setMemo("買い物"));
    expect(result.current.isDirty).toBe(true);
    // 本文を消せば、切り替え状態が残っていても未保存ではなくなります。
    act(() => result.current.setMemo(""));
    expect(result.current.isDirty).toBe(false);
    expect(result.current.isMarkdown).toBe(true);
  });

  it("未保存の新規メモで切り替えると初回保存が.mdになる", async () => {
    saveNoteMock.mockResolvedValue("買い物.md");
    const { result, editorValue } = setup();
    act(() => result.current.setMemo("買い物"));
    editorValue.current = "買い物";
    act(() => result.current.toggleMarkdown());

    await act(async () => {
      await result.current.saveMemo();
    });
    expect(saveNoteMock).toHaveBeenCalledWith("買い物", null, "md");
    expect(result.current.filename).toBe("買い物.md");
    expect(result.current.isDirty).toBe(false);
  });

  it("切り替えたまま別のメモを開こうとすると未保存確認になる", () => {
    const { result } = setup();
    act(() => result.current.requestOpenNote({ filename: "買い物.txt", content: "買い物" }));
    act(() => result.current.toggleMarkdown());
    act(() => result.current.requestOpenNote({ filename: "次.txt", content: "次の内容" }));
    expect(result.current.pendingAction?.type).toBe("open");
  });
});
