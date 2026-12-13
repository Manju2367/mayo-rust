import { describe, expect, it } from "vitest";
import { getErrorMessage } from "./errors";

describe("getErrorMessage", () => {
  it("Rustコマンドの文字列エラーをそのまま返す", () => {
    expect(getErrorMessage("メモを保存できませんでした", "保存失敗")).toBe(
      "メモを保存できませんでした",
    );
  });

  it("Errorのメッセージを返す", () => {
    expect(getErrorMessage(new Error("失敗しました"), "保存失敗")).toBe("失敗しました");
  });

  it("空白だけの文字列はフォールバックを返す", () => {
    expect(getErrorMessage("  ", "保存失敗")).toBe("保存失敗");
  });

  it("メッセージが空のErrorはフォールバックを返す", () => {
    expect(getErrorMessage(new Error(""), "保存失敗")).toBe("保存失敗");
  });

  it("その他の値はフォールバックを返す", () => {
    expect(getErrorMessage(null, "保存失敗")).toBe("保存失敗");
    expect(getErrorMessage({ message: "失敗" }, "保存失敗")).toBe("保存失敗");
    expect(getErrorMessage(undefined, "保存失敗")).toBe("保存失敗");
  });
});
