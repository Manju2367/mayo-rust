import { describe, expect, it } from "vitest";
// @ts-expect-error @types/nodeを入れていないため型エラーになります
import { readFileSync } from "node:fs";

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
