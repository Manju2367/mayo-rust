// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import AppDialogs from "./AppDialogs";

describe("AppDialogsの終了ダイアログ", () => {
  // jsdomにはdialog要素のshowModalがないため、表示だけ代替します。
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
  };
  it("保存中は保存しない・キャンセルを押せない", () => {
    const onDiscardAndQuit = vi.fn();
    const onCancelQuit = vi.fn();
    render(
      <AppDialogs
        pendingAction={null}
        onCancelPendingAction={vi.fn()}
        onConfirmPendingAction={vi.fn()}
        isQuitDialogOpen
        quitError=""
        isSaving
        onSaveAndQuit={vi.fn()}
        onDiscardAndQuit={onDiscardAndQuit}
        onCancelQuit={onCancelQuit}
      />,
    );
    const discard = screen.getByRole("button", { name: "保存しない" });
    const cancel = screen.getByRole("button", { name: "キャンセル" });
    expect(discard.getAttribute("aria-disabled")).toBe("true");
    expect(cancel.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(discard);
    fireEvent.click(cancel);
    expect(onDiscardAndQuit).not.toHaveBeenCalled();
    expect(onCancelQuit).not.toHaveBeenCalled();
  });

  it("ダイアログ外の空白クリックでは閉じず、Escとキャンセルでは閉じる", () => {
    const onCancelQuit = vi.fn();
    const { container } = render(
      <AppDialogs
        pendingAction={null}
        onCancelPendingAction={vi.fn()}
        onConfirmPendingAction={vi.fn()}
        isQuitDialogOpen
        quitError=""
        isSaving={false}
        onSaveAndQuit={vi.fn()}
        onDiscardAndQuit={vi.fn()}
        onCancelQuit={onCancelQuit}
      />,
    );
    const dialog = container.querySelector("dialog[open]");
    if (!dialog) throw new Error("終了ダイアログが見つかりません");
    // ::backdropへの押下は<dialog>要素自体が対象になる。
    fireEvent.pointerDown(dialog);
    fireEvent.pointerUp(dialog);
    fireEvent.click(dialog);
    expect(onCancelQuit).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancelQuit).toHaveBeenCalledTimes(1);

    fireEvent.click(within(container).getByRole("button", { name: "キャンセル" }));
    expect(onCancelQuit).toHaveBeenCalledTimes(2);
  });
});
