import { describe, expect, it } from "vitest";
// @ts-expect-error @types/nodeを入れていないため型エラーになります
import { readFileSync } from "node:fs";

function readProjectFile(path: string): string {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

const css = readProjectFile("./App.css");
const gitignore = readProjectFile("../.gitignore");
const packageJson = readProjectFile("../package.json");
const fetchScript = readProjectFile("../scripts/fetch-bold-font.mjs");

describe("M PLUS 2の@font-face", () => {
  it("通常ウェイトはMedium、semibold/boldはBoldを使う", () => {
    expect(css).toContain('src: url("/MPLUS2-Medium.otf")');
    expect(css).toContain("font-weight: 400 500;");
    expect(css).toContain('src: url("/MPLUS2-Bold.otf")');
    expect(css).toContain("font-weight: 600 700;");
  });

  it("Medium1ファイルで全ウェイトをまかなう宣言に戻らない", () => {
    expect(css).not.toContain("font-weight: 400 700;");
  });

  it("Boldは固定コミットから取得し、dev/build前に必ず用意する", () => {
    expect(fetchScript).toContain(
      "coz-m/MPLUS_FONTS/34b54fff61c86537aa4bcc176225e92d5825b00b/fonts/MPLUS2/otf/MPLUS2-Bold.otf",
    );
    expect(fetchScript).toContain(
      "23f794d67632162860149ddf8f1a65dde4e689a7fb72853e5458e3f7c6052b1e",
    );
    expect(packageJson).toContain('"predev": "npm run fetch:font"');
    expect(packageJson).toContain('"prebuild": "npm run fetch:font"');
    expect(gitignore).toContain("public/MPLUS2-Bold.otf");
  });
});
