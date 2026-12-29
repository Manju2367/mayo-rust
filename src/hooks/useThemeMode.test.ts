// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useThemeMode } from "./useThemeMode";
import type { ThemeMode } from "../api";

const loadThemeMode = vi.fn<() => Promise<ThemeMode>>();
vi.mock("../api", () => ({
  loadThemeMode: () => loadThemeMode(),
  saveThemeMode: vi.fn(async () => {}),
}));

describe("useThemeModeの読み込み競合", () => {
  it("起動直後の切り替えを後から解決した読み込みで上書きしない", async () => {
    let resolveLoad: (mode: ThemeMode) => void = () => {};
    loadThemeMode.mockReturnValue(
      new Promise<ThemeMode>((resolve) => {
        resolveLoad = resolve;
      }),
    );
    const { result } = renderHook(() => useThemeMode());
    await act(async () => result.current[1]("dark"));
    expect(result.current[0]).toBe("dark");
    await act(async () => resolveLoad("light"));
    expect(result.current[0]).toBe("dark");
  });

  it("触っていなければ読み込み結果を反映する", async () => {
    loadThemeMode.mockResolvedValue("dark");
    const { result } = renderHook(() => useThemeMode());
    await act(async () => {});
    expect(result.current[0]).toBe("dark");
  });
});
