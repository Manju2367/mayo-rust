import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import NoteListLoading from "./NoteListLoading";
import { getErrorMessage } from "../errors";
import { nextWrappedIndex } from "../wrappedIndex";
import { splitSearchTerms } from "../search";
import { isMarkdownFilename } from "../noteFilename";
import {
  deleteNote,
  listNotes,
  openNote,
  searchNotes,
  type NoteDocument,
  type NoteSearchResult,
  type NoteSummary,
} from "../api";
import {
  pixel,
  proportional,
  Table,
  type TableColumn,
  useTableSortable,
  useTableSortableState,
} from "@astryxdesign/core/Table";

interface NoteTableRow extends NoteSummary, Record<string, unknown> {
  actions: string;
  snippet: NoteSearchResult["snippet"];
}

interface NoteListProps {
  onOpenNote: (note: NoteDocument, searchQuery?: string) => void;
  onCreateNew: () => void;
  onNoteDeleted: (filename: string) => void;
  onDialogOpenChange: (isOpen: boolean) => void;
  /** 保存中に削除すると保存完了でファイルが復活するため、その間は削除を止めます。 */
  isSaving: boolean;
  /** 件数表示はフッターに出すため、表示文字列を親へ渡します。 */
  onCountTextChange: (text: string) => void;
}

type SortKey = "filename" | "updatedAt";

/**
 * ファイル名の中で検索語に一致した部分の範囲（元の文字列の位置）を返します。
 * İ のように小文字化で長さが変わる文字でも位置がずれないよう、
 * 小文字化後の位置から元の位置への対応表を作ります。
 * 小文字化で増えた文字の一部だけに一致する場合は採用しません
 * （一覧検索の判定と揃えるためです）。
 */
export function filenameHighlightRanges(filename: string, query: string): [number, number][] {
  const terms = splitSearchTerms(query);
  if (terms.length === 0) return [];
  let lowerFilename = "";
  // 小文字化後の各位置に対応する、元の文字列での開始・終了位置です。
  // 境界に揃わない位置は -1 にして、一致として採用しない目印にします。
  const originalStarts: number[] = [];
  const originalEnds: number[] = [];
  let originalIndex = 0;
  for (const character of filename) {
    const lowered = character.toLowerCase();
    for (let offset = 0; offset < lowered.length; offset += 1) {
      originalStarts.push(offset === 0 ? originalIndex : -1);
      originalEnds.push(offset === lowered.length - 1 ? originalIndex + character.length : -1);
    }
    lowerFilename += lowered;
    originalIndex += character.length;
  }
  const ranges: [number, number][] = [];
  for (const term of terms) {
    // 検索語も1文字ずつ小文字化し、一覧検索（Rust側）の判定と揃えます。
    // 文字列全体の小文字化だと、末尾の Σ が ς になるなど文脈で変わります。
    const lowerTerm = [...term].map((character) => character.toLowerCase()).join("");
    let from = 0;
    for (;;) {
      const start = lowerFilename.indexOf(lowerTerm, from);
      if (start < 0) break;
      const end = start + lowerTerm.length;
      const originalStart = originalStarts[start];
      const originalEnd = originalEnds[end - 1];
      if (originalStart >= 0 && originalEnd >= 0) {
        ranges.push([originalStart, originalEnd]);
        from = end;
      } else {
        // 境界に揃わない一致は飛ばし、次の位置から探し直します。
        from = start + 1;
      }
    }
  }
  return ranges;
}

/** ファイル名の中で検索語に一致した部分をハイライトして返します。 */
function renderFilenameHighlights(filename: string, ranges: [number, number][]) {
  if (ranges.length === 0) return filename;
  ranges.sort((left, right) => left[0] - right[0]);
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  merged.forEach(([start, end], index) => {
    if (cursor < start) parts.push(filename.slice(cursor, start));
    parts.push(
      <mark key={index} className="memo-search-highlight">
        {filename.slice(start, end)}
      </mark>,
    );
    cursor = end;
  });
  if (cursor < filename.length) parts.push(filename.slice(cursor));
  return parts;
}

// セルごとに生成すると行数分コストがかかるため、モジュールで1つだけ持ちます。
const updatedAtFormatter = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function formatUpdatedAt(timestamp: number) {
  return updatedAtFormatter.format(timestamp);
}

function NoteList({
  onOpenNote,
  onCreateNew,
  onNoteDeleted,
  onDialogOpenChange,
  isSaving,
  onCountTextChange,
}: NoteListProps) {
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [openingFilename, setOpeningFilename] = useState<string | null>(null);
  const [openError, setOpenError] = useState("");
  const [pendingDelete, setPendingDelete] = useState<NoteSummary | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [selectedFilename, setSelectedFilename] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<NoteSearchResult[] | null>(null);
  const [searchError, setSearchError] = useState("");
  // 削除後に現在の検索語で検索し直すためのリビジョンです。
  const [searchRevision, setSearchRevision] = useState(0);
  // 古い検索の結果で新しい検索を上書きしないための世代番号です。
  const searchGenerationRef = useRef(0);
  const panelRef = useRef<HTMLElement>(null);
  // 表示文字列から行を逆引きせず、ファイル名でボタンを引けるようにします。
  const filenameButtonsRef = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    onDialogOpenChange(pendingDelete !== null);
    return () => onDialogOpenChange(false);
  }, [onDialogOpenChange, pendingDelete]);

  const loadNotes = useCallback(async () => {
    setIsLoading(true);
    setLoadError("");
    try {
      setNotes(await listNotes());
    } catch (error) {
      setLoadError(getErrorMessage(error, "メモ一覧を読み込めませんでした。"));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadNotes();
  }, [loadNotes]);

  const isSearching = searchQuery.trim() !== "";
  const countText =
    isSearching && searchResults !== null
      ? `${searchResults.length.toLocaleString("ja-JP")} 件 / 全${notes.length.toLocaleString("ja-JP")} 件`
      : `${notes.length.toLocaleString("ja-JP")} 件`;
  useEffect(() => {
    onCountTextChange(countText);
  }, [countText, onCountTextChange]);
  useEffect(() => {
    const generation = ++searchGenerationRef.current;
    if (!isSearching) {
      setSearchResults(null);
      setSearchError("");
      return;
    }
    // 入力が落ち着いてから検索し、途中の入力では前の検索を破棄します。
    const timer = window.setTimeout(() => {
      searchNotes(searchQuery)
        .then((results) => {
          if (searchGenerationRef.current !== generation) return;
          setSearchResults(results);
          setSearchError("");
        })
        .catch((error: unknown) => {
          if (searchGenerationRef.current !== generation) return;
          setSearchError(getErrorMessage(error, "メモを検索できませんでした。"));
        });
    }, 200);
    return () => window.clearTimeout(timer);
  }, [isSearching, searchQuery, searchRevision]);

  useEffect(() => {
    panelRef.current?.focus();
  }, [panelRef]);

  useEffect(() => {
    if (pendingDelete === null) return;
    const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]');
    const buttons = Array.from(
      dialog?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [],
    );
    if (buttons.length === 0) return;

    buttons[0].focus();
    function trapDialogTab(event: KeyboardEvent) {
      if (event.key !== "Tab") return;
      const activeIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const direction = event.shiftKey ? -1 : 1;
      const nextIndex = nextWrappedIndex(activeIndex, direction, buttons.length);
      event.preventDefault();
      buttons[nextIndex].focus();
    }
    document.addEventListener("keydown", trapDialogTab, true);
    return () => document.removeEventListener("keydown", trapDialogTab, true);
  }, [pendingDelete]);

  useEffect(() => {
    for (const [filename, button] of filenameButtonsRef.current) {
      button.closest("tr")?.toggleAttribute("data-selected", filename === selectedFilename);
    }
    // 検索窓を編集中は、結果が更新されてもフォーカスを奪いません。
    if (selectedFilename !== null && document.activeElement?.id !== "note-search-input") {
      filenameButtonsRef.current.get(selectedFilename)?.focus();
    }
  }, [selectedFilename, notes, searchResults]);

  const displayNotes = useMemo<NoteSearchResult[]>(
    () =>
      isSearching && searchResults !== null
        ? searchResults
        : notes.map((note) => ({ ...note, snippet: null })),
    [notes, searchResults, isSearching],
  );
  const tableData = useMemo(
    () => displayNotes.map((note) => ({ ...note, actions: "" })),
    [displayNotes],
  );
  const { sortedData, sortConfig } = useTableSortableState<NoteTableRow, SortKey>({
    data: tableData,
    defaultSort: [{ sortKey: "updatedAt", direction: "descending" }],
    comparators: {
      filename: (left, right) =>
        left.filename.localeCompare(right.filename, "ja-JP", {
          numeric: true,
          sensitivity: "base",
        }),
    },
  });
  const sortPlugin = useTableSortable<NoteTableRow, SortKey>(sortConfig);

  // ファイル名ハイライトの範囲は、検索語と表示行が変わったときだけ計算します。
  // 描画のたびに全行分を計算し直さないためです。
  const filenameHighlights = useMemo(() => {
    const rangesByFilename = new Map<string, [number, number][]>();
    if (isSearching) {
      for (const note of sortedData) {
        rangesByFilename.set(note.filename, filenameHighlightRanges(note.filename, searchQuery));
      }
    }
    return rangesByFilename;
  }, [isSearching, searchQuery, sortedData]);

  useEffect(() => {
    setSelectedFilename(null);
  }, [sortConfig]);

  function focusNote(filename: string) {
    setSelectedFilename(filename);
    filenameButtonsRef.current.get(filename)?.focus();
  }

  const handleOpenNote = useCallback(
    async (note: NoteSummary) => {
      if (openingFilename) return;

      setOpeningFilename(note.filename);
      setOpenError("");
      try {
        const document = await openNote(note.filename);
        setOpeningFilename(null);
        onOpenNote(document, isSearching ? searchQuery : undefined);
      } catch (error) {
        setOpenError(getErrorMessage(error, "メモを開けませんでした。"));
        setOpeningFilename(null);
      }
    },
    [onOpenNote, openingFilename, isSearching, searchQuery],
  );

  const requestDelete = useCallback(
    (note: NoteSummary) => {
      if (isDeleting || isSaving) return;
      setDeleteError("");
      setPendingDelete(note);
    },
    [isDeleting, isSaving],
  );

  const columns = useMemo<TableColumn<NoteTableRow>[]>(
    () => [
      {
        key: "filename",
        header: "ファイル名",
        width: proportional(1),
        sortable: true,
        renderCell: (note) => (
          <VStack gap={0}>
            <Button
              ref={(button) => {
                if (button) filenameButtonsRef.current.set(note.filename, button);
                else filenameButtonsRef.current.delete(note.filename);
              }}
              label={note.filename}
              className="note-filename-button"
              variant="ghost"
              tabIndex={-1}
              width="100%"
              isDisabled={openingFilename !== null}
              isLoading={openingFilename === note.filename}
              onFocus={() => setSelectedFilename(note.filename)}
              onClick={() => void handleOpenNote(note)}
            >
              {isSearching
                ? renderFilenameHighlights(
                    note.filename,
                    filenameHighlights.get(note.filename) ?? [],
                  )
                : note.filename}
              {isMarkdownFilename(note.filename) && (
                <Badge label="MD" variant="neutral" className="note-md-badge" />
              )}
            </Button>
            {note.snippet && (
              <Text as="span" color="secondary" className="note-snippet">
                {note.snippet.map((segment, index) =>
                  segment.isMatch ? (
                    <mark key={index} className="memo-search-highlight">
                      {segment.text}
                    </mark>
                  ) : (
                    <span key={index}>{segment.text}</span>
                  ),
                )}
              </Text>
            )}
          </VStack>
        ),
      },
      {
        key: "updatedAt",
        header: "更新日時",
        width: proportional(1),
        sortable: true,
        renderCell: (note) => (
          <Button
            label={formatUpdatedAt(note.updatedAt)}
            variant="ghost"
            tabIndex={-1}
            isDisabled={openingFilename !== null}
            onFocus={() => setSelectedFilename(note.filename)}
            onClick={() => void handleOpenNote(note)}
          />
        ),
      },
      {
        key: "actions",
        header: "操作",
        width: pixel(48),
        renderCell: (note) => (
          <IconButton
            label="削除"
            icon={
              <Text as="span" className="note-delete-icon">
                {null}
              </Text>
            }
            className="note-delete-button"
            variant="destructive"
            size="sm"
            tabIndex={-1}
            isDisabled={isDeleting || isSaving}
            onClick={() => requestDelete(note)}
          />
        ),
      },
    ],
    [
      isDeleting,
      isSaving,
      handleOpenNote,
      openingFilename,
      requestDelete,
      isSearching,
      filenameHighlights,
    ],
  );

  async function deleteNoteAndUpdate(note: NoteSummary, clearPending: boolean) {
    if (isDeleting || isSaving) return;
    setIsDeleting(true);
    setDeleteError("");
    try {
      await deleteNote(note.filename);
      // 実行中の検索が削除前の結果を返しても復活しないよう、世代を進めて破棄し、
      // 現在の検索語で検索し直します。削除に失敗した場合は進めません。
      searchGenerationRef.current += 1;
      setSearchRevision((revision) => revision + 1);
      const remaining = sortedData.filter((item) => item.filename !== note.filename);
      setNotes((currentNotes) => currentNotes.filter((item) => item.filename !== note.filename));
      setSearchResults((currentResults) =>
        currentResults === null
          ? null
          : currentResults.filter((item) => item.filename !== note.filename),
      );
      onNoteDeleted(note.filename);
      if (clearPending) setPendingDelete(null);
      setSelectedFilename(remaining[0]?.filename ?? null);
    } catch (error) {
      setDeleteError(getErrorMessage(error, "メモを削除できませんでした。"));
    } finally {
      setIsDeleting(false);
    }
  }

  async function deletePendingNote() {
    if (!pendingDelete) return;
    await deleteNoteAndUpdate(pendingDelete, true);
  }

  async function deleteNoteImmediately(note: NoteSummary) {
    await deleteNoteAndUpdate(note, false);
  }

  function handleListKeydown(event: React.KeyboardEvent<HTMLElement>) {
    // 検索窓にフォーカスがある間はリストのショートカットを無効にし、
    // Escでのみリストへフォーカスを戻します。検索語と結果は維持します。
    if ((event.target as HTMLElement).id === "note-search-input") {
      if (event.key === "Escape" && !event.nativeEvent.isComposing) {
        event.preventDefault();
        if (selectedFilename !== null && filenameButtonsRef.current.has(selectedFilename)) {
          filenameButtonsRef.current.get(selectedFilename)?.focus();
        } else {
          panelRef.current?.focus();
        }
      }
      return;
    }
    if (event.nativeEvent.isComposing || pendingDelete !== null) return;
    const target = event.target as HTMLElement;
    const rowButton = target.closest("button");

    const selectedIndex = sortedData.findIndex((note) => note.filename === selectedFilename);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (sortedData.length === 0) return;
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      const nextIndex = nextWrappedIndex(selectedIndex, direction, sortedData.length);
      focusNote(sortedData[nextIndex].filename);
      return;
    }

    const selected = sortedData[selectedIndex];
    if (!selected) return;
    if (event.key === "Enter" && rowButton?.closest("tbody")) {
      event.preventDefault();
      void handleOpenNote(selected);
    } else if (
      ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "d") ||
      event.key === "Delete"
    ) {
      event.preventDefault();
      requestDelete(selected);
    } else if (
      (event.ctrlKey || event.metaKey) &&
      event.shiftKey &&
      event.key.toLowerCase() === "d"
    ) {
      event.preventDefault();
      void deleteNoteImmediately(selected);
    }
  }

  const deleteDescription = pendingDelete
    ? `「${pendingDelete.filename}」を完全に削除します。この操作は元に戻せません。${deleteError ? ` ${deleteError}` : ""}`
    : "選択したメモを完全に削除します。この操作は元に戻せません。";

  return (
    <VStack
      as="section"
      id="note-list-panel"
      ref={panelRef}
      tabIndex={-1}
      className="note-list-panel"
      padding={4}
      gap={3}
      onKeyDownCapture={(event) => {
        if ((event.target as HTMLElement).id === "note-search-input") {
          if (event.key === "Tab") event.preventDefault();
          return;
        }
        if (event.key !== "Tab" || pendingDelete !== null) return;
        const headers = Array.from(
          panelRef.current?.querySelectorAll<HTMLElement>("thead button") ?? [],
        );
        if (headers.length === 0) return;
        event.preventDefault();
        const currentIndex = headers.indexOf(document.activeElement as HTMLElement);
        const direction = event.shiftKey ? -1 : 1;
        const nextIndex = nextWrappedIndex(currentIndex, direction, headers.length);
        headers[nextIndex].focus();
      }}
      onKeyDown={handleListKeydown}
    >
      <HStack gap={3} vAlign="end" justify="between" wrap="wrap">
        <Heading level={2}>保存したメモ</Heading>
        <TextInput
          id="note-search-input"
          containerClassName="note-search-input"
          size="sm"
          label="メモを検索"
          isLabelHidden
          type="search"
          autoComplete="off"
          placeholder="メモを検索"
          tabIndex={-1}
          value={searchQuery}
          onChange={setSearchQuery}
        />
      </HStack>
      {searchError && <Text role="alert">{searchError}</Text>}

      {isLoading ? (
        <NoteListLoading showHeader={false} />
      ) : loadError ? (
        <VStack gap={2}>
          <Text role="alert">{loadError}</Text>
          <Button
            label="再読み込み"
            variant="secondary"
            tabIndex={-1}
            onClick={() => void loadNotes()}
          />
        </VStack>
      ) : (
        <Table
          data={sortedData}
          columns={columns}
          idKey="filename"
          plugins={{ sort: sortPlugin }}
          density="compact"
          hasHover
          className="note-list-table"
          textOverflow="truncate"
          emptyState={
            isSearching ? (
              <EmptyState
                title="一致するメモがありません"
                description="検索語を変えてみてください。"
                isCompact
              />
            ) : (
              <EmptyState
                title="保存されたメモはありません"
                description="新しいメモを作成すると、ここに表示されます。"
                actions={
                  <Button
                    label="メモを書く"
                    variant="primary"
                    tabIndex={-1}
                    onClick={onCreateNew}
                  />
                }
                isCompact
              />
            )
          }
        />
      )}

      {openingFilename && (
        <Text role="status" aria-live="polite">
          メモを開いています…
        </Text>
      )}
      {openError && <Text role="alert">{openError}</Text>}
      {deleteError && !pendingDelete && <Text role="alert">{deleteError}</Text>}

      <AlertDialog
        isOpen={pendingDelete !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen && !isDeleting) {
            setPendingDelete(null);
            setDeleteError("");
          }
        }}
        title="メモを削除しますか？"
        description={deleteDescription}
        actionLabel="削除する"
        cancelLabel="キャンセル"
        onAction={deletePendingNote}
        isActionLoading={isDeleting}
      />
    </VStack>
  );
}

export default NoteList;
