import { describe, expect, it } from "vitest";
// @ts-expect-error @types/nodeを入れていないため型エラーになります
import { readFileSync } from "node:fs";

// jsdomでは実レイアウトを検証できないため、App.cssの規則が
// 消えていないことだけを文字列で確認します。
function readProjectFile(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

const css = readProjectFile("./App.css");
const gitignore = readProjectFile("../.gitignore");
const packageJson = readProjectFile("../package.json");

describe("M PLUS 2の@font-face", () => {
  it("通常ウェイトはMedium、600〜800はExtraBoldを使う", () => {
    expect(css).toContain('src: url("/MPLUS2-Medium.woff2")');
    expect(css).toContain("font-weight: 400 500;");
    expect(css).toContain('src: url("/MPLUS2-ExtraBold.woff2")');
    expect(css).toContain("font-weight: 600 800;");
    expect(css).not.toContain('src: url("/MPLUS2-Bold.woff2")');
  });

  it("Markdownの太字は800、見出しはbold指定のままにする", () => {
    expect(css).toMatch(/\.memo-md-strong \{[^}]*font-weight: 800;/);
    expect(css).toMatch(/\.memo-md-heading \{[^}]*font-weight: var\(--font-weight-bold\);/);
  });

  it("Medium1ファイルで全ウェイトをまかなう宣言に戻らない", () => {
    expect(css).not.toContain("font-weight: 400 700;");
  });

  it("フォントは同梱し、ビルド時取得のフックを持たない", () => {
    expect(packageJson).not.toContain('"fetch:font"');
    expect(packageJson).not.toContain('"predev"');
    expect(packageJson).not.toContain('"prebuild"');
    expect(gitignore).not.toContain("public/MPLUS2-Bold.woff2");
    expect(gitignore).not.toContain("public/MPLUS2-ExtraBold.woff2");
  });
});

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

describe("一覧のMDラベル", () => {
  it("灰色ではなくアクセント系の淡い色にする", () => {
    // 両テーマともトークン側で色が切り替わります。
    expect(css).toMatch(
      /\.note-md-badge \{[^}]*background-color: var\(--color-accent-muted\);[^}]*color: var\(--color-text-accent\);/,
    );
  });
});
