import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { Table, pixel, proportional, type TableColumn } from "@astryxdesign/core/Table";
import { VStack } from "@astryxdesign/core/VStack";

interface LoadingRow extends Record<string, unknown> {
  id: number;
  filename: string;
  updatedAt: string;
  actions: string;
}

const rows: LoadingRow[] = Array.from({ length: 10 }, (_, id) => ({
  id,
  filename: "",
  updatedAt: "",
  actions: "",
}));

const columns: TableColumn<LoadingRow>[] = [
  {
    key: "filename",
    header: "ファイル名",
    width: proportional(1),
    renderCell: (row) => <Skeleton width="78%" height="1.5rem" index={row.id} />,
  },
  {
    key: "updatedAt",
    header: "更新日時",
    width: proportional(1),
    renderCell: (row) => <Skeleton width="66%" height="1.5rem" index={row.id + 1} />,
  },
  {
    key: "actions",
    header: "操作",
    width: pixel(48),
    renderCell: (row) => <Skeleton width="1.5rem" height="1.5rem" index={row.id + 2} />,
  },
];

interface NoteListLoadingProps {
  /**
   * 見出しと検索窓の骨格も出すか。一覧本体の中で読み込み中表示に
   * 使う場合は見出しが既にあるため false にします。
   */
  showHeader?: boolean;
}

function NoteListLoading({ showHeader = true }: NoteListLoadingProps) {
  return (
    <VStack gap={3}>
      {showHeader && (
        <HStack gap={3} vAlign="end" justify="between" wrap="wrap">
          <Heading level={2}>保存したメモ</Heading>
          <Skeleton width="12rem" height="2rem" />
        </HStack>
      )}
      <Table
        data={rows}
        columns={columns}
        idKey="id"
        density="compact"
        hasHover={false}
        textOverflow="truncate"
      />
    </VStack>
  );
}

export default NoteListLoading;
