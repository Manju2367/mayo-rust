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
  it("通常ウェイトはMedium、semibold/boldはBold、800はExtraBoldを使う", () => {
    expect(css).toContain('src: url("/MPLUS2-Medium.otf")');
    expect(css).toContain("font-weight: 400 500;");
    expect(css).toContain('src: url("/MPLUS2-Bold.otf")');
    expect(css).toContain("font-weight: 600 700;");
    expect(css).toContain('src: url("/MPLUS2-ExtraBold.otf")');
    expect(css).toContain("font-weight: 800;");
  });

  it("Markdownの太字だけ800にし、見出しはboldのままにする", () => {
    expect(css).toMatch(/\.memo-md-strong \{[^}]*font-weight: 800;/);
    expect(css).toMatch(/\.memo-md-heading \{[^}]*font-weight: var\(--font-weight-bold\);/);
  });

  it("Medium1ファイルで全ウェイトをまかなう宣言に戻らない", () => {
    expect(css).not.toContain("font-weight: 400 700;");
  });

  it("BoldとExtraBoldは固定コミットから取得し、dev/build前に必ず用意する", () => {
    expect(fetchScript).toContain(
      "coz-m/MPLUS_FONTS/34b54fff61c86537aa4bcc176225e92d5825b00b/fonts/MPLUS2/otf",
    );
    expect(fetchScript).toContain('"MPLUS2-Bold.otf"');
    expect(fetchScript).toContain(
      "23f794d67632162860149ddf8f1a65dde4e689a7fb72853e5458e3f7c6052b1e",
    );
    expect(fetchScript).toContain('"MPLUS2-ExtraBold.otf"');
    expect(fetchScript).toContain(
      "404116e44170c544409dc5064ff3c67d313ffc68112ff618cf618c2a0c716e13",
    );
    expect(packageJson).toContain('"predev": "npm run fetch:font"');
    expect(packageJson).toContain('"prebuild": "npm run fetch:font"');
    expect(gitignore).toContain("public/MPLUS2-Bold.otf");
    expect(gitignore).toContain("public/MPLUS2-ExtraBold.otf");
  });
});
