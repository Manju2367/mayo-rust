import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Button } from "@astryxdesign/core/Button";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import type { NoteDocument } from "../api";

export type PendingAction =
  { type: "open"; note: NoteDocument; searchQuery?: string } | { type: "new" };

interface AppDialogsProps {
  pendingAction: PendingAction | null;
  onCancelPendingAction: () => void;
  onConfirmPendingAction: () => void;
  isQuitDialogOpen: boolean;
  quitError: string;
  isSaving: boolean;
  onSaveAndQuit: () => void;
  onDiscardAndQuit: () => void;
  onCancelQuit: () => void;
}

function AppDialogs({
  pendingAction,
  onCancelPendingAction,
  onConfirmPendingAction,
  isQuitDialogOpen,
  quitError,
  isSaving,
  onSaveAndQuit,
  onDiscardAndQuit,
  onCancelQuit,
}: AppDialogsProps) {
  const discardDescription =
    pendingAction?.type === "open"
      ? `保存されていない変更があります。「${pendingAction.note.filename}」を開くと、現在の編集内容は失われます。`
      : "保存されていない変更があります。新しいメモを作成すると、現在の編集内容は失われます。";

  return (
    <>
      <AlertDialog
        isOpen={pendingAction !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) onCancelPendingAction();
        }}
        title="編集内容を破棄しますか？"
        description={discardDescription}
        actionLabel={pendingAction?.type === "open" ? "破棄して開く" : "破棄して新規作成"}
        actionVariant="destructive"
        cancelLabel="編集を続ける"
        onAction={onConfirmPendingAction}
      />

      <Dialog
        isOpen={isQuitDialogOpen}
        onOpenChange={(isOpen) => {
          // 保存中はEsc等でも閉じず、保存の完了を待ちます。
          if (!isOpen && !isSaving) onCancelQuit();
        }}
        // 他のダイアログ（AlertDialog）と同じく、空白クリックでは閉じず
        // Escとボタンでのみ閉じます。
        purpose="form"
      >
        <VStack gap={3}>
          <Heading level={2}>未保存のメモがあります</Heading>
          <Text>終了する前に、メモを保存しますか？</Text>
          {quitError && <Text role="alert">{quitError}</Text>}
          <HStack gap={2} wrap="wrap" justify="end">
            <Button
              label="保存して終了"
              variant="primary"
              isLoading={isSaving}
              onClick={onSaveAndQuit}
            />
            <Button
              label="保存しない"
              variant="destructive"
              isDisabled={isSaving}
              onClick={onDiscardAndQuit}
            />
            <Button
              label="キャンセル"
              variant="secondary"
              isDisabled={isSaving}
              onClick={onCancelQuit}
            />
          </HStack>
        </VStack>
      </Dialog>
    </>
  );
}

export default AppDialogs;
