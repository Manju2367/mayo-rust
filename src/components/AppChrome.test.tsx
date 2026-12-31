// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);
import AppFooter from "./AppFooter";
import MemoFileHeading from "./MemoFileHeading";
import UpdateHeaderStatus from "./UpdateHeaderStatus";

describe("UpdateHeaderStatus", () => {
  it("アップデートもエラーもなければ何も出さない", () => {
    const { container } = render(
      <UpdateHeaderStatus
        hasAvailableUpdate={false}
        isDebugUpdate={false}
        updateProgress={null}
        isUpdateDownloading={false}
        isUpdateReady={false}
        updateError=""
        onInstallUpdate={vi.fn()}
        onDismissUpdateError={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("準備完了で「更新する」が出て、Tab順序には入らない", () => {
    const onInstallUpdate = vi.fn();
    render(
      <UpdateHeaderStatus
        hasAvailableUpdate
        isDebugUpdate={false}
        updateProgress={100}
        isUpdateDownloading={false}
        isUpdateReady
        updateError=""
        onInstallUpdate={onInstallUpdate}
        onDismissUpdateError={vi.fn()}
      />,
    );
    const button = screen.getByRole("button", { name: "更新する" });
    expect(button.tabIndex).toBe(-1);
    fireEvent.click(button);
    expect(onInstallUpdate).toHaveBeenCalledTimes(1);
  });

  it("エラー時は文言と「閉じる」が出る", () => {
    const onDismissUpdateError = vi.fn();
    render(
      <UpdateHeaderStatus
        hasAvailableUpdate={false}
        isDebugUpdate={false}
        updateProgress={null}
        isUpdateDownloading={false}
        isUpdateReady={false}
        updateError="失敗"
        onInstallUpdate={vi.fn()}
        onDismissUpdateError={onDismissUpdateError}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("更新を適用できませんでした");
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    expect(onDismissUpdateError).toHaveBeenCalledTimes(1);
  });
});

describe("MemoFileHeading", () => {
  it("拡張子を除いた名前とMDラベル、未保存ラベルを出す", () => {
    render(<MemoFileHeading filename="買い物.md" isMarkdown isDirty />);
    expect(screen.getByText("買い物")).toBeTruthy();
    expect(screen.getByText("MD")).toBeTruthy();
    expect(screen.getByText("＊ 未保存")).toBeTruthy();
  });

  it("新規メモでは保存済みラベルを出さない", () => {
    render(<MemoFileHeading filename={null} isMarkdown={false} isDirty={false} />);
    expect(screen.getByText("新規メモ")).toBeTruthy();
    expect(screen.getByText("TXT")).toBeTruthy();
    expect(screen.queryByText("✓ 保存済み")).toBeNull();
  });
});

describe("AppFooter", () => {
  it("メモ画面では文字数とホバー中URL、倍率を出す", () => {
    render(
      <AppFooter
        currentPage="memo"
        characterCount={1234}
        noteCountText=""
        hoveredLinkUrl="https://example.com"
        fontScale={120}
        onResetZoom={vi.fn()}
        onPreviewFontScale={vi.fn()}
        onCommitFontScale={vi.fn()}
      />,
    );
    expect(screen.getByText("1,234 文字")).toBeTruthy();
    expect(screen.getByText("https://example.com")).toBeTruthy();
    expect(screen.getByText("120%")).toBeTruthy();
    expect(screen.getByRole("button", { name: "文字倍率を100%に戻す" }).tabIndex).toBe(-1);
  });

  it("リスト画面では件数だけを出し、倍率操作は出さない", () => {
    render(
      <AppFooter
        currentPage="list"
        characterCount={0}
        noteCountText="3 件"
        hoveredLinkUrl="https://example.com"
        fontScale={100}
        onResetZoom={vi.fn()}
        onPreviewFontScale={vi.fn()}
        onCommitFontScale={vi.fn()}
      />,
    );
    expect(screen.getByText("3 件")).toBeTruthy();
    expect(screen.queryByText("https://example.com")).toBeNull();
    expect(screen.queryByRole("button", { name: "文字倍率を100%に戻す" })).toBeNull();
  });
});
