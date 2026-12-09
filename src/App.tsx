import { useState, type FormEvent } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import "./App.css";

function App() {
  const [name, setName] = useState("");
  const [greeting, setGreeting] = useState("");

  function greet(event: FormEvent<HTMLElement>) {
    event.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName) setGreeting(`${trimmedName}さん、こんにちは！`);
  }

  return (
    <VStack as="main" className="app-shell" maxWidth="40rem" minHeight="100vh" padding={4} justify="center" gap={4}>
      <VStack gap={1}>
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Heading level={1}>Astryx UI チェック</Heading>
          <Badge label="動作確認" variant="success" />
        </HStack>
        <Text color="secondary">入力・ボタン・バッジを試すシンプルな画面です。</Text>
      </VStack>

      <Card>
        <VStack as="form" gap={3} onSubmit={greet}>
          <TextInput
            label="お名前"
            value={name}
            onChange={setName}
            placeholder="例：Mayo"
          />
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Button label="あいさつする" type="submit" variant="primary" />
            {greeting && <Text role="status">{greeting}</Text>}
          </HStack>
        </VStack>
      </Card>
    </VStack>
  );
}

export default App;
