import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { Table, pixel, proportional, type TableColumn } from "@astryxdesign/core/Table";
import { Text } from "@astryxdesign/core/Text";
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
    width: pixel(96),
    renderCell: (row) => <Skeleton width="4rem" height="1.5rem" index={row.id + 2} />,
  },
];

function NoteListLoading() {
  return (
    <VStack gap={3}>
      <HStack gap={3} vAlign="center" justify="between">
        <VStack gap={0.5}>
          <Heading level={2}>保存したメモ</Heading>
          <Text color="secondary">— 件</Text>
        </VStack>
      </HStack>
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
