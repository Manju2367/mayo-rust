import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { VStack } from "@astryxdesign/core/VStack";
import "./App.css";

function App() {
  const [memo, setMemo] = useState("");
  const memoInput = useRef<HTMLTextAreaElement>(null);
  const isDirty = memo.length > 0;

  useEffect(() => {
    if (!isTauri()) return;

    let disposed = false;
    let unlisten: (() => void) | undefined;

    void getCurrentWindow()
      .onFocusChanged(({ payload: focused }) => {
        if (focused) memoInput.current?.focus();
      })
      .then((stopListening) => {
        if (disposed) stopListening();
        else unlisten = stopListening;
      });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  function createNewMemo() {
    if (isDirty && !window.confirm("入力中の内容を破棄して、新しいメモを作成しますか？")) return;
    setMemo("");
    memoInput.current?.focus();
  }

  return (
    <VStack
      as="main"
      className="app-shell"
      width="100%"
      minHeight="100vh"
      padding={4}
      hAlign="center"
      justify="center"
      gap={3}
    >
      <Card width="100%" maxWidth="48rem">
        <VStack gap={3}>
          <HStack gap={3} vAlign="center" justify="between" wrap="wrap">
            <VStack gap={0.5}>
              <Heading level={1}>クイックメモ</Heading>
              <Text color="secondary">思いついたことを、すぐ書き留める。</Text>
            </VStack>
            <HStack gap={2} vAlign="center" wrap="wrap">
              {isDirty && <Badge label="未保存" variant="warning" />}
              <Button label="新規メモ" variant="secondary" onClick={createNewMemo} />
            </HStack>
          </HStack>

          <TextArea
            ref={memoInput}
            label="メモの内容"
            isLabelHidden
            hasAutoFocus
            rows={18}
            value={memo}
            onChange={setMemo}
            placeholder="ここにメモを書き留めます…"
            hasSpellCheck={false}
          />

          <HStack gap={2} vAlign="center" justify="between" wrap="wrap">
            <Text color="secondary" role="status" aria-live="polite">
              {isDirty ? "未保存の変更があります" : "すぐに書き始められます"}
            </Text>
            <Text color="secondary">{memo.length.toLocaleString("ja-JP")} 文字</Text>
          </HStack>
        </VStack>
      </Card>
    </VStack>
  );
}

export default App;
