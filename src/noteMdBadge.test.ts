import { describe, expect, it } from "vitest";
// @ts-expect-error @types/nodeを入れていないため型エラーになります
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("./App.css", import.meta.url), "utf8");

describe("一覧のMDラベル", () => {
  it("灰色ではなくアクセント系の淡い色にする", () => {
    // 両テーマともトークン側で色が切り替わります。
    expect(css).toMatch(
      /\.note-md-badge \{[^}]*background-color: var\(--color-accent-muted\);[^}]*color: var\(--color-text-accent\);/,
    );
  });
});
