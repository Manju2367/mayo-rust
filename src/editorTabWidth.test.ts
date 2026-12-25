import { describe, expect, it } from "vitest";
// @ts-expect-error @types/nodeを入れていないため型エラーになります
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("./App.css", import.meta.url), "utf8");

describe("タブ文字の表示幅", () => {
  it("リスト1段分（記号領域の固定幅）と同じ幅にする", () => {
    // CodeMirrorがインラインスタイルでtab-size（列数）を書くため、
    // 長さ指定には!importantが必要です。実レイアウトでの一致は
    // headless Chromiumで計測済みで、ここでは規則の消失だけを防ぎます。
    expect(css).toMatch(
      /\.memo-editor \.cm-content \{[^}]*--memo-md-marker-width: 1\.75em;[^}]*tab-size: var\(--memo-md-marker-width\) !important;/,
    );
  });
});
