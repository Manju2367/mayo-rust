import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";

interface UpdateDialogProps {
  isOpen: boolean;
  version: string;
  isDownloading: boolean;
  progress: number | null;
  isReady: boolean;
  error: string;
  onInstall: () => void;
  onLater: () => void;
}

function UpdateDialog({
  isOpen,
  version,
  isDownloading,
  progress,
  isReady,
  error,
  onInstall,
  onLater,
}: UpdateDialogProps) {
  return (
    <Dialog isOpen={isOpen} onOpenChange={(open) => { if (!open && isReady) onLater(); }} purpose="info">
      <VStack gap={3}>
        <Heading level={2}>アップデートがあります</Heading>
        <Text>バージョン {version} が見つかりました。</Text>
        {isDownloading && <Text>アップデートをダウンロードしています。</Text>}
        {isDownloading && (
          <ProgressBar
            label="アップデートのダウンロード"
            value={progress ?? 0}
            isIndeterminate={progress === null}
            hasValueLabel={progress !== null}
          />
        )}
        {isReady && <Text>ダウンロードが完了しました。再起動して適用できます。</Text>}
        {error && <Text role="alert">{error}</Text>}
        {isReady && (
          <HStack gap={2} wrap="wrap" justify="end">
            <Button label="あとで" variant="secondary" onClick={onLater} />
            <Button label="再起動して適用" variant="primary" onClick={onInstall} />
          </HStack>
        )}
        {error && <HStack justify="end"><Button label="閉じる" variant="secondary" onClick={onLater} /></HStack>}
      </VStack>
    </Dialog>
  );
}

export default UpdateDialog;
