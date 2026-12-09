import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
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
  onBack: () => void;
  onNoteDeleted: (filename: string) => void;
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

function NoteList({ onOpenNote, onCreateNew, onBack, onNoteDeleted }: NoteListProps) {
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [openingFilename, setOpeningFilename] = useState<string | null>(null);
  const [openError, setOpenError] = useState("");
  const [pendingDelete, setPendingDelete] = useState<NoteSummary | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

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

  const { sortedData, sortConfig } = useTableSortableState<NoteTableRow, SortKey>({
    data: useMemo(() => notes.map((note) => ({ ...note, actions: "" })), [notes]),
    defaultSort: [{ sortKey: "updatedAt", direction: "descending" }],
    comparators: {
      filename: (left, right) =>
        left.filename.localeCompare(right.filename, "ja-JP", { numeric: true, sensitivity: "base" }),
    },
  });
  const sortPlugin = useTableSortable<NoteTableRow, SortKey>(sortConfig);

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
      width: proportional(1, { minWidth: 180 }),
      sortable: true,
      renderCell: (note) => (
        <Button
          label={note.filename}
          variant="ghost"
          isDisabled={openingFilename !== null}
          isLoading={openingFilename === note.filename}
          onClick={() => void openNote(note)}
        />
      ),
    },
    {
      key: "updatedAt",
      header: "更新日時",
      width: proportional(1, { minWidth: 180 }),
      sortable: true,
      renderCell: (note) => <Text>{formatUpdatedAt(note.updatedAt)}</Text>,
    },
    {
      key: "actions",
      header: "操作",
      width: pixel(96),
      renderCell: (note) => (
        <Button
          label="削除"
          variant="destructive"
          size="sm"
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
      setNotes((currentNotes) => currentNotes.filter((item) => item.filename !== note.filename));
      onNoteDeleted(note.filename);
      setPendingDelete(null);
    } catch (error) {
      setDeleteError(getErrorMessage(error, "メモを削除できませんでした。"));
    } finally {
      setIsDeleting(false);
    }
  }

  const deleteDescription = pendingDelete
    ? `「${pendingDelete.filename}」を完全に削除します。この操作は元に戻せません。${deleteError ? ` ${deleteError}` : ""}`
    : "選択したメモを完全に削除します。この操作は元に戻せません。";

  return (
    <VStack as="section" gap={3}>
      <HStack gap={3} vAlign="center" justify="between" wrap="wrap">
        <VStack gap={0.5}>
          <Heading level={2}>保存したメモ</Heading>
          <Text color="secondary">{notes.length.toLocaleString("ja-JP")} 件</Text>
        </VStack>
        <HStack gap={2} wrap="wrap">
          <Button label="新規メモ" variant="primary" onClick={onCreateNew} />
          <Button label="メモへ戻る" variant="secondary" onClick={onBack} />
        </HStack>
      </HStack>

      {isLoading ? (
        <Text role="status" aria-live="polite">メモ一覧を読み込んでいます…</Text>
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
