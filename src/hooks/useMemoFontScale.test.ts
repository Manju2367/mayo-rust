// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { clampMemoFontScale, useMemoFontScale } from "./useMemoFontScale";

const loadMemoFontScale = vi.fn<() => Promise<number>>();
vi.mock("../api", () => ({
  loadMemoFontScale: () => loadMemoFontScale(),
  saveMemoFontScale: vi.fn(async () => {}),
}));

describe("clampMemoFontScale", () => {
  it("10%刻みに丸める", () => {
    expect(clampMemoFontScale(100)).toBe(100);
    expect(clampMemoFontScale(104)).toBe(100);
    expect(clampMemoFontScale(105)).toBe(110);
  });

  it("50〜200%の範囲に収める", () => {
    expect(clampMemoFontScale(10)).toBe(50);
    expect(clampMemoFontScale(999)).toBe(200);
  });
});

describe("useMemoFontScaleの読み込み競合", () => {
  it("起動直後の変更を後から解決した読み込みで上書きしない", async () => {
    let resolveLoad: (scale: number) => void = () => {};
    loadMemoFontScale.mockReturnValue(
      new Promise<number>((resolve) => {
        resolveLoad = resolve;
      }),
    );
    const { result } = renderHook(() => useMemoFontScale());
    act(() => result.current.zoomIn());
    expect(result.current.fontScale).toBe(110);
    await act(async () => resolveLoad(150));
    expect(result.current.fontScale).toBe(110);
  });

  it("触っていなければ読み込み結果を反映する", async () => {
    loadMemoFontScale.mockResolvedValue(150);
    const { result } = renderHook(() => useMemoFontScale());
    await act(async () => {});
    expect(result.current.fontScale).toBe(150);
  });
});
