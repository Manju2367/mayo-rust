// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NoteList, { filenameHighlightRanges } from "./NoteList";
import { deleteNote, listNotes, searchNotes, type NoteSearchResult } from "../api";

// jsdomにはダイアログ表示のAPIがないため、開閉だけを行う代用品を置きます。
HTMLDialogElement.prototype.showModal = function showModal() {
  this.open = true;
};
HTMLDialogElement.prototype.close = function close() {
  this.open = false;
};

vi.mock("../api", () => ({
  deleteNote: vi.fn(),
  listNotes: vi.fn(),
  openNote: vi.fn(),
  searchNotes: vi.fn(),
}));

const noteA = { filename: "a.txt", updatedAt: 2 };
const noteB = { filename: "b.txt", updatedAt: 1 };
const searchResult = (note: typeof noteA): NoteSearchResult => ({ ...note, snippet: null });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function waitForDebounce() {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 250));
  });
}

function renderNoteList() {
  return render(
    <NoteList
      onOpenNote={vi.fn()}
      onCreateNew={vi.fn()}
      onNoteDeleted={vi.fn()}
      onDialogOpenChange={vi.fn()}
      isSaving={false}
      onCountTextChange={vi.fn()}
    />,
  );
}

async function startSearchWithPendingResult() {
  const pendingSearch = deferred<NoteSearchResult[]>();
  vi.mocked(searchNotes).mockReturnValueOnce(pendingSearch.promise);
  renderNoteList();
  await screen.findByText("a.txt");
  fireEvent.change(screen.getByPlaceholderText("メモを検索"), { target: { value: "メモ" } });
  await waitForDebounce();
  expect(searchNotes).toHaveBeenCalledTimes(1);
  return pendingSearch;
}

async function requestDeleteFirstNote() {
  fireEvent.click(screen.getAllByLabelText("削除")[0]);
  fireEvent.click(await screen.findByText("削除する"));
}

describe("NoteListの検索と削除", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listNotes).mockResolvedValue([noteA, noteB]);
  });

  it("検索実行中に削除したメモが、遅れて返った検索結果で復活しない", async () => {
    const pendingSearch = await startSearchWithPendingResult();
    vi.mocked(deleteNote).mockResolvedValue(undefined);
    vi.mocked(searchNotes).mockResolvedValue([searchResult(noteB)]);

    await requestDeleteFirstNote();
    await act(async () => {
      pendingSearch.resolve([searchResult(noteA), searchResult(noteB)]);
    });

    expect(screen.queryByText("a.txt")).toBeNull();
    expect(screen.getByText("b.txt")).toBeTruthy();

    // 削除後は現在の検索語で検索し直します。
    await waitForDebounce();
    expect(searchNotes).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("a.txt")).toBeNull();
    expect(screen.getByText("b.txt")).toBeTruthy();
  });

  it("削除に失敗した場合は実行中の検索結果を破棄せず、検索し直さない", async () => {
    const pendingSearch = await startSearchWithPendingResult();
    vi.mocked(deleteNote).mockRejectedValue(new Error("削除できません"));

    await requestDeleteFirstNote();
    await act(async () => {
      pendingSearch.resolve([searchResult(noteA), searchResult(noteB)]);
    });
    await waitForDebounce();

    expect(searchNotes).toHaveBeenCalledTimes(1);
    expect(screen.getByText("a.txt")).toBeTruthy();
    expect(screen.getByText("b.txt")).toBeTruthy();
  });
});

describe("filenameHighlightRanges", () => {
  it("小文字化で長さが変わる文字があっても位置がずれない", () => {
    // İ は小文字化すると2文字になるため、単純な位置の流用では
    // 後ろの x ではなく . と t がハイライトされてしまいます。
    expect(filenameHighlightRanges("İx.txt", "x")).toEqual([
      [1, 2],
      [4, 5],
    ]);
    expect(filenameHighlightRanges("İx.txt", "İ")).toEqual([[0, 1]]);
  });

  it("小文字化で増えた文字の一部だけには一致しない", () => {
    expect(filenameHighlightRanges("İ.txt", "i")).toEqual([]);
    expect(filenameHighlightRanges("aİb.txt", "ai")).toEqual([]);
    // 境界に揃わない一致の後ろにある通常の一致は拾います。
    expect(filenameHighlightRanges("İi.txt", "i")).toEqual([[1, 2]]);
  });

  it("通常の大文字小文字を区別しない一致は従来通り", () => {
    expect(filenameHighlightRanges("Hello.txt", "hello")).toEqual([[0, 5]]);
    expect(filenameHighlightRanges("ΟΣ.txt", "ΟΣ")).toEqual([[0, 2]]);
  });
});
