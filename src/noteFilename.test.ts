import { describe, expect, it } from "vitest";
import { isMarkdownFilename } from "./noteFilename";

describe("isMarkdownFilename", () => {
  it(".mdで終わるファイル名だけをMarkdownと判定する", () => {
    expect(isMarkdownFilename("買い物.md")).toBe(true);
    expect(isMarkdownFilename("買い物.MD")).toBe(true);
    expect(isMarkdownFilename("買い物.txt")).toBe(false);
    expect(isMarkdownFilename("買い物.md.txt")).toBe(false);
    expect(isMarkdownFilename("md")).toBe(false);
  });
});
