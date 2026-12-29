// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listen } from "@tauri-apps/api/event";
import { loadShortcutRegistrationError } from "../api";
import { useShortcutRegistrationWarning } from "./useShortcutRegistrationWarning";

const showToast = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(),
}));

vi.mock("../api", () => ({
  loadShortcutRegistrationError: vi.fn(),
}));

vi.mock("@astryxdesign/core/Toast", () => ({
  useToast: () => showToast,
}));

const listenMock = vi.mocked(listen);
const loadErrorMock = vi.mocked(loadShortcutRegistrationError);

beforeEach(() => {
  vi.clearAllMocks();
  listenMock.mockResolvedValue(() => {});
});

describe("useShortcutRegistrationWarning", () => {
  it("登録失敗が残っていたらToastで知らせる", async () => {
    loadErrorMock.mockResolvedValue("already registered");

    renderHook(() => useShortcutRegistrationWarning());
    await act(async () => {});

    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ uniqueID: "shortcut-registration-error" }),
    );
  });

  it("登録できていれば何も出さない", async () => {
    loadErrorMock.mockResolvedValue(null);

    renderHook(() => useShortcutRegistrationWarning());
    await act(async () => {});

    expect(showToast).not.toHaveBeenCalled();
  });

  it("後から届いた失敗イベントでも知らせる", async () => {
    loadErrorMock.mockResolvedValue(null);
    let handler: (() => void) | undefined;
    listenMock.mockImplementation((_event, callback) => {
      handler = callback as () => void;
      return Promise.resolve(() => {});
    });

    renderHook(() => useShortcutRegistrationWarning());
    await act(async () => {});
    act(() => handler?.());

    expect(showToast).toHaveBeenCalledTimes(1);
  });
});
