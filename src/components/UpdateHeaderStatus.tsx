import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/HStack";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";

interface UpdateHeaderStatusProps {
  hasAvailableUpdate: boolean;
  isDebugUpdate: boolean;
  updateProgress: number | null;
  isUpdateDownloading: boolean;
  isUpdateReady: boolean;
  updateError: string;
  onInstallUpdate: () => void;
  onDismissUpdateError: () => void;
}

/**
 * ヘッダーのアップデート表示です。状態と操作は useAppUpdate が持ちます。
 * 補助UIのため、ボタンはTab順序から外します。
 */
function UpdateHeaderStatus({
  hasAvailableUpdate,
  isDebugUpdate,
  updateProgress,
  isUpdateDownloading,
  isUpdateReady,
  updateError,
  onInstallUpdate,
  onDismissUpdateError,
}: UpdateHeaderStatusProps) {
  if (!hasAvailableUpdate && !isDebugUpdate && updateError === "") return null;

  return (
    <HStack className="update-header-status" gap={2} vAlign="center">
      {(isUpdateDownloading || updateError) && (
        <Text color="secondary" role={updateError ? "alert" : undefined}>
          {updateError ? "更新を適用できませんでした" : "更新をダウンロード中"}
        </Text>
      )}
      {isUpdateDownloading && (
        <VStack className="update-progress-slot" gap={0}>
          <ProgressBar
            label="アップデートのダウンロード"
            value={updateProgress ?? 0}
            isIndeterminate={updateProgress === null}
            isLabelHidden
            hasValueLabel={updateProgress !== null}
          />
        </VStack>
      )}
      {isUpdateReady && (
        <Button tabIndex={-1} label="更新する" variant="primary" onClick={onInstallUpdate} />
      )}
      {updateError && (
        <Button tabIndex={-1} label="閉じる" variant="secondary" onClick={onDismissUpdateError} />
      )}
    </HStack>
  );
}

export default UpdateHeaderStatus;
