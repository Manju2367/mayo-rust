import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import NoteListLoading from "./NoteListLoading";
import {
  pixel,
  proportional,
  Table,
  type TableColumn,
  useTableSortable,
  useTableSortableState,
} from "@astryxdesign/core/Table";

interface NoteSummary extends Record<string, unknown> {
  filename: string;
  updatedAt: number;
}

interface NoteTableRow extends NoteSummary {
  actions: string;
}

interface NoteDocument {
  filename: string;
  content: string;
}

interface NoteListProps {
  onOpenNote: (note: NoteDocument) => void;
  onCreateNew: () => void;
  onNoteDeleted: (filename: string) => void;
  onDialogOpenChange: (isOpen: boolean) => void;
}

type SortKey = "filename" | "updatedAt";

function formatUpdatedAt(timestamp: number) {
  return new Date(timestamp).toLocaleString("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function NoteList({ onOpenNote, onCreateNew, onNoteDeleted, onDialogOpenChange }: NoteListProps) {
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [openingFilename, setOpeningFilename] = useState<string | null>(null);
  const [openError, setOpenError] = useState("");
  const [pendingDelete, setPendingDelete] = useState<NoteSummary | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [selectedFilename, setSelectedFilename] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    onDialogOpenChange(pendingDelete !== null);
    return () => onDialogOpenChange(false);
  }, [onDialogOpenChange, pendingDelete]);

  const loadNotes = useCallback(async () => {
    setIsLoading(true);
    setLoadError("");
    try {
      setNotes(await invoke<NoteSummary[]>("list_notes"));
    } catch (error) {
      setLoadError(getErrorMessage(error, "メモ一覧を読み込めませんでした。"));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadNotes();
  }, [loadNotes]);

  useEffect(() => {
    panelRef.current?.focus();
  }, [panelRef]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const allowedHeaders = Array.from(panel.querySelectorAll<HTMLElement>("thead button"));
    const allFocusable = Array.from(panel.querySelectorAll<HTMLElement>(
      "button, a[href], input, select, textarea, [tabindex]",
    ));
    for (const element of allFocusable) {
      element.tabIndex = allowedHeaders.includes(element) ? 0 : -1;
    }
  }, [isLoading, notes, loadError]);

  useEffect(() => {
    if (pendingDelete === null) return;
    const dialog = document.querySelector<HTMLElement>('[role="alertdialog"]');
    const buttons = Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    if (buttons.length === 0) return;

    buttons[0].focus();
    function trapDialogTab(event: KeyboardEvent) {
      if (event.key !== "Tab") return;
      const activeIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const direction = event.shiftKey ? -1 : 1;
      const nextIndex = activeIndex < 0
        ? (direction === 1 ? 0 : buttons.length - 1)
        : (activeIndex + direction + buttons.length) % buttons.length;
      event.preventDefault();
      buttons[nextIndex].focus();
    }
    document.addEventListener("keydown", trapDialogTab, true);
    return () => document.removeEventListener("keydown", trapDialogTab, true);
  }, [pendingDelete]);

  useEffect(() => {
    const rows = Array.from(panelRef.current?.querySelectorAll("tbody tr") ?? []);
    for (const row of rows) {
      const filename = Array.from(row.querySelectorAll("button"))[0]?.textContent?.trim();
      row.toggleAttribute("data-selected", filename === selectedFilename);
    }
    const button = Array.from(panelRef.current?.querySelectorAll("button") ?? [])
      .find((item) => item.textContent?.trim() === selectedFilename);
    button?.focus();
  }, [selectedFilename, notes]);

  const { sortedData, sortConfig } = useTableSortableState<NoteTableRow, SortKey>({
    data: useMemo(() => notes.map((note) => ({ ...note, actions: "" })), [notes]),
    defaultSort: [{ sortKey: "updatedAt", direction: "descending" }],
    comparators: {
      filename: (left, right) =>
        left.filename.localeCompare(right.filename, "ja-JP", { numeric: true, sensitivity: "base" }),
    },
  });
  const sortPlugin = useTableSortable<NoteTableRow, SortKey>(sortConfig);

  useEffect(() => {
    setSelectedFilename(null);
  }, [sortConfig]);

  function focusNote(filename: string) {
    const button = Array.from(panelRef.current?.querySelectorAll("button") ?? [])
      .find((item) => item.textContent?.trim() === filename);
    setSelectedFilename(filename);
    button?.focus();
  }

  const openNote = useCallback(async (note: NoteSummary) => {
    if (openingFilename) return;

    setOpeningFilename(note.filename);
    setOpenError("");
    try {
      const document = await invoke<NoteDocument>("open_note", { filename: note.filename });
      setOpeningFilename(null);
      onOpenNote(document);
    } catch (error) {
      setOpenError(getErrorMessage(error, "メモを開けませんでした。"));
      setOpeningFilename(null);
    }
  }, [onOpenNote, openingFilename]);

  const requestDelete = useCallback((note: NoteSummary) => {
    if (isDeleting) return;
    setDeleteError("");
    setPendingDelete(note);
  }, [isDeleting]);

  const columns = useMemo<TableColumn<NoteTableRow>[]>(() => [
    {
      key: "filename",
      header: "ファイル名",
      width: proportional(1),
      sortable: true,
      renderCell: (note) => (
        <Button
          label={note.filename}
          className="note-filename-button"
          variant="ghost"
          tabIndex={-1}
          width="100%"
          isDisabled={openingFilename !== null}
          isLoading={openingFilename === note.filename}
          onFocus={() => setSelectedFilename(note.filename)}
          onClick={() => void openNote(note)}
        />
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
          tabIndex={0}
          isDisabled={openingFilename !== null}
          onFocus={() => setSelectedFilename(note.filename)}
          onClick={() => void openNote(note)}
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
          icon={<Text as="span" className="note-delete-icon">{null}</Text>}
          className="note-delete-button"
          variant="destructive"
          size="sm"
          tabIndex={-1}
          isDisabled={isDeleting}
          onClick={() => requestDelete(note)}
        />
      ),
    },
  ], [isDeleting, openNote, openingFilename, requestDelete]);

  async function deletePendingNote() {
    if (!pendingDelete || isDeleting) return;

    const note = pendingDelete;
    setIsDeleting(true);
    setDeleteError("");
    try {
      await invoke("delete_note", { filename: note.filename });
      const remaining = sortedData.filter((item) => item.filename !== note.filename);
      setNotes((currentNotes) => currentNotes.filter((item) => item.filename !== note.filename));
      onNoteDeleted(note.filename);
      setPendingDelete(null);
      setSelectedFilename(remaining[0]?.filename ?? null);
    } catch (error) {
      setDeleteError(getErrorMessage(error, "メモを削除できませんでした。"));
    } finally {
      setIsDeleting(false);
    }
  }

  async function deleteNoteImmediately(note: NoteSummary) {
    if (isDeleting) return;
    setIsDeleting(true);
    setDeleteError("");
    try {
      await invoke("delete_note", { filename: note.filename });
      const remaining = sortedData.filter((item) => item.filename !== note.filename);
      setNotes((currentNotes) => currentNotes.filter((item) => item.filename !== note.filename));
      onNoteDeleted(note.filename);
      setSelectedFilename(remaining[0]?.filename ?? null);
    } catch (error) {
      setDeleteError(getErrorMessage(error, "メモを削除できませんでした。"));
    } finally {
      setIsDeleting(false);
    }
  }

  function handleListKeydown(event: React.KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || pendingDelete !== null) return;
    const target = event.target as HTMLElement;
    const rowButton = target.closest("button");

    const selectedIndex = sortedData.findIndex((note) => note.filename === selectedFilename);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (sortedData.length === 0) return;
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      const nextIndex = selectedIndex < 0
        ? (direction === 1 ? 0 : sortedData.length - 1)
        : (selectedIndex + direction + sortedData.length) % sortedData.length;
      focusNote(sortedData[nextIndex].filename);
      return;
    }

    const selected = sortedData[selectedIndex];
    if (!selected) return;
    if (event.key === "Enter" && rowButton?.closest("tbody")) {
      event.preventDefault();
      void openNote(selected);
    } else if ((event.key.toLowerCase() === "d" && !event.ctrlKey && !event.metaKey) || event.key === "Delete") {
      event.preventDefault();
      requestDelete(selected);
    } else if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "d") {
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
        if (event.key !== "Tab" || pendingDelete !== null) return;
        const headers = Array.from(panelRef.current?.querySelectorAll<HTMLElement>("thead button") ?? []);
        if (headers.length === 0) return;
        event.preventDefault();
        const currentIndex = headers.indexOf(document.activeElement as HTMLElement);
        const direction = event.shiftKey ? -1 : 1;
        const nextIndex = currentIndex < 0
          ? (direction === 1 ? 0 : headers.length - 1)
          : (currentIndex + direction + headers.length) % headers.length;
        headers[nextIndex].focus();
      }}
      onKeyDown={handleListKeydown}
      onFocusCapture={(event) => {
        const button = (event.target as HTMLElement).closest("button");
        const filename = button?.textContent?.trim();
        if (filename && sortedData.some((note) => note.filename === filename)) {
          setSelectedFilename(filename);
        }
      }}
    >
      <HStack gap={3} vAlign="center" justify="between" wrap="wrap">
        <VStack gap={0.5}>
          <Heading level={2}>保存したメモ</Heading>
          <Text color="secondary">{notes.length.toLocaleString("ja-JP")} 件</Text>
        </VStack>
      </HStack>

      {isLoading ? (
        <NoteListLoading />
      ) : loadError ? (
        <VStack gap={2}>
          <Text role="alert">{loadError}</Text>
          <Button label="再読み込み" variant="secondary" onClick={() => void loadNotes()} />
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
            <EmptyState
              title="保存されたメモはありません"
              description="新しいメモを作成すると、ここに表示されます。"
              actions={<Button label="メモを書く" variant="primary" onClick={onCreateNew} />}
              isCompact
            />
          }
        />
      )}

      {openingFilename && <Text role="status" aria-live="polite">メモを開いています…</Text>}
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
