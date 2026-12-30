import { vi } from "vitest";
import type { MemoEditorHandle } from "../components/MemoEditor";

/**
 * フックテスト用のエディタスタブです。必要なメソッドだけ
 * overridesで差し替えて使います。focusは呼び出し確認ができるよう
 * モックになっています。
 */
export function createEditorStub(overrides: Partial<MemoEditorHandle> = {}) {
  return {
    current: {
      focus: vi.fn(),
      getValue: () => "",
      replaceRange: () => true,
      replaceRanges: () => true,
      undo: () => true,
      refresh: () => {},
      ...overrides,
    } satisfies MemoEditorHandle,
  };
}
