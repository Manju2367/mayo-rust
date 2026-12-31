import type { ReactNode } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { HStack } from "@astryxdesign/core/HStack";
import { Text } from "@astryxdesign/core/Text";

interface MemoFileHeadingProps {
  filename: string | null;
  isMarkdown: boolean;
  isDirty: boolean;
  /** 検索表示中は検索ツールバーが右側に入ります。 */
  children?: ReactNode;
}

/** メモ画面のファイル名・形式・保存状態の見出しです。 */
function MemoFileHeading({ filename, isMarkdown, isDirty, children }: MemoFileHeadingProps) {
  return (
    <HStack className="memo-file-heading" gap={2}>
      <HStack className="memo-file-info" gap={2} vAlign="end">
        <Text>{filename ? filename.replace(/\.(?:txt|md)$/i, "") : "新規メモ"}</Text>
        <Badge
          label={isMarkdown ? "MD" : "TXT"}
          variant="neutral"
          className={isMarkdown ? "note-md-badge memo-format-badge" : "memo-format-badge"}
        />
        {isDirty ? (
          <Badge label="＊ 未保存" variant="red" />
        ) : (
          filename && <Badge label="✓ 保存済み" variant="success" />
        )}
      </HStack>
      {children}
    </HStack>
  );
}

export default MemoFileHeading;
