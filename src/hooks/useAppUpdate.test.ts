// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { check } from "@tauri-apps/plugin-updater";
import { isDebugUpdateRequested } from "../api";
import { useAppUpdate } from "./useAppUpdate";

let tauri = true;

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => tauri,
}));

vi.mock("@tauri-apps/plugin-updater", () => ({
  check: vi.fn(),
}));

vi.mock("../api", () => ({
  isDebugUpdateRequested: vi.fn(),
}));

const checkMock = vi.mocked(check);
const debugMock = vi.mocked(isDebugUpdateRequested);

type DownloadEvent =
  | { event: "Started"; data: { contentLength?: number } }
  | { event: "Progress"; data: { chunkLength: number } }
  | { event: "Finished" };

/** download時に進捗イベントを順に流す、テスト用のUpdateを作ります。 */
function fakeUpdate(events: DownloadEvent[] = []) {
  return {
    download: vi.fn(async (onEvent: (event: DownloadEvent) => void) => {
      for (const event of events) onEvent(event);
    }),
    install: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  tauri = true;
  debugMock.mockResolvedValue(false);
  // 本番ビルドでのみ実チェックが走るため、テストではDEVを切ります。
  vi.stubEnv("DEV", false);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("useAppUpdate", () => {
  it("Tauri外では何もしない", async () => {
    tauri = false;

    const { result } = renderHook(() => useAppUpdate());
    await act(async () => {});

    expect(debugMock).not.toHaveBeenCalled();
    expect(checkMock).not.toHaveBeenCalled();
    expect(result.current.hasAvailableUpdate).toBe(false);
    await expect(result.current.prepareInstall(false)).resolves.toBe("none");
  });

  it("アップデートが無ければ待機状態のまま", async () => {
    checkMock.mockResolvedValue(null);

    const { result } = renderHook(() => useAppUpdate());
    await act(async () => {});

    expect(result.current.hasAvailableUpdate).toBe(false);
    expect(result.current.isUpdateDownloading).toBe(false);
    expect(result.current.isUpdateReady).toBe(false);
    expect(result.current.updateError).toBe("");
    await expect(result.current.installIfPending()).resolves.toEqual({
      attempted: false,
      error: null,
    });
  });

  it("ダウンロード進捗を経て準備完了になり、終了時に適用できる", async () => {
    const update = fakeUpdate([
      { event: "Started", data: { contentLength: 200 } },
      { event: "Progress", data: { chunkLength: 50 } },
      { event: "Progress", data: { chunkLength: 150 } },
      { event: "Finished" },
    ]);
    checkMock.mockResolvedValue(update as never);

    const { result } = renderHook(() => useAppUpdate());
    await act(async () => {});

    expect(result.current.hasAvailableUpdate).toBe(true);
    expect(result.current.updateProgress).toBe(100);
    expect(result.current.isUpdateDownloading).toBe(false);
    expect(result.current.isUpdateReady).toBe(true);

    // 未保存があるときは確認が要り、キャンセルすれば適用待ちは消えます。
    await expect(result.current.prepareInstall(true)).resolves.toBe("needs-confirmation");
    act(() => result.current.cancelPendingInstall());
    await expect(result.current.installIfPending()).resolves.toEqual({
      attempted: false,
      error: null,
    });
    expect(update.install).not.toHaveBeenCalled();

    await expect(result.current.prepareInstall(false)).resolves.toBe("ready");
    await expect(result.current.installIfPending()).resolves.toEqual({
      attempted: true,
      error: null,
    });
    expect(update.install).toHaveBeenCalledTimes(1);
  });

  it("総量不明のダウンロードでは進捗を出さず、完了で100%になる", async () => {
    const update = fakeUpdate([
      { event: "Started", data: {} },
      { event: "Progress", data: { chunkLength: 10 } },
    ]);
    checkMock.mockResolvedValue(update as never);

    const { result } = renderHook(() => useAppUpdate());
    await act(async () => {});

    // Finishedが無くてもdownload解決で準備完了になります。
    expect(result.current.updateProgress).toBeNull();
    expect(result.current.isUpdateReady).toBe(true);
  });

  it("確認に失敗したらエラーを保持し、消せる", async () => {
    checkMock.mockRejectedValue(new Error("network down"));

    const { result } = renderHook(() => useAppUpdate());
    await act(async () => {});

    expect(result.current.isUpdateDownloading).toBe(false);
    expect(result.current.updateError).not.toBe("");
    act(() => result.current.dismissUpdateError());
    expect(result.current.updateError).toBe("");
  });

  it("適用に失敗したらエラーを返し、適用待ちは解除される", async () => {
    const update = fakeUpdate();
    update.install.mockRejectedValue(new Error("install failed"));
    checkMock.mockResolvedValue(update as never);

    const { result } = renderHook(() => useAppUpdate());
    await act(async () => {});
    await expect(result.current.prepareInstall(false)).resolves.toBe("ready");

    let first!: Awaited<ReturnType<typeof result.current.installIfPending>>;
    await act(async () => {
      first = await result.current.installIfPending();
    });
    expect(first.attempted).toBe(true);
    expect(first.error).not.toBeNull();
    expect(result.current.updateError).toBe(first.error);

    // 失敗後は通常の終了処理へ進めるよう、再試行はしません。
    await expect(result.current.installIfPending()).resolves.toEqual({
      attempted: false,
      error: null,
    });
    expect(update.install).toHaveBeenCalledTimes(1);
  });

  it("ダウンロード中に破棄されたらUpdateを閉じる", async () => {
    const update = fakeUpdate();
    let finishDownload: (() => void) | undefined;
    update.download.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishDownload = resolve;
        }),
    );
    checkMock.mockResolvedValue(update as never);

    const { result, unmount } = renderHook(() => useAppUpdate());
    await act(async () => {});
    expect(result.current.isUpdateDownloading).toBe(true);

    unmount();
    expect(update.close).toHaveBeenCalledTimes(1);

    // 破棄後にダウンロードが終わっても準備完了にはしません。
    await act(async () => finishDownload?.());
    expect(result.current.isUpdateReady).toBe(false);
  });

  it("ダウンロード未完了では適用準備にならず、完了後に準備できる", async () => {
    const update = fakeUpdate();
    let finishDownload: (() => void) | undefined;
    update.download.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishDownload = resolve;
        }),
    );
    checkMock.mockResolvedValue(update as never);

    const { result } = renderHook(() => useAppUpdate());
    await act(async () => {});
    expect(result.current.isUpdateDownloading).toBe(true);
    expect(result.current.isUpdateReady).toBe(false);

    // 未完了のまま「更新する」が来ても、適用待ちにはしません。
    await expect(result.current.prepareInstall(false)).resolves.toBe("none");
    await expect(result.current.installIfPending()).resolves.toEqual({
      attempted: false,
      error: null,
    });
    expect(update.install).not.toHaveBeenCalled();

    await act(async () => finishDownload?.());
    expect(result.current.isUpdateReady).toBe(true);
    await expect(result.current.prepareInstall(false)).resolves.toBe("ready");
  });

  it("ダウンロードに失敗したら対象と進捗を残さず、適用準備にもならない", async () => {
    const update = fakeUpdate();
    update.download.mockImplementation(async (onEvent: (event: DownloadEvent) => void) => {
      onEvent({ event: "Started", data: { contentLength: 200 } });
      onEvent({ event: "Progress", data: { chunkLength: 50 } });
      throw new Error("download failed");
    });
    checkMock.mockResolvedValue(update as never);

    const { result } = renderHook(() => useAppUpdate());
    await act(async () => {});

    expect(result.current.updateError).not.toBe("");
    expect(result.current.hasAvailableUpdate).toBe(false);
    expect(result.current.updateProgress).toBeNull();
    expect(result.current.isUpdateDownloading).toBe(false);
    expect(result.current.isUpdateReady).toBe(false);
    await expect(result.current.prepareInstall(false)).resolves.toBe("none");
    expect(update.install).not.toHaveBeenCalled();
  });

  it("デバッグ表示は進捗を進めて準備完了になり、更新操作で消える", async () => {
    vi.useFakeTimers();
    debugMock.mockResolvedValue(true);

    const { result } = renderHook(() => useAppUpdate());
    await act(async () => {});
    expect(result.current.isDebugUpdate).toBe(true);
    expect(result.current.isUpdateDownloading).toBe(true);
    expect(checkMock).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(2500);
    });
    expect(result.current.updateProgress).toBe(100);
    expect(result.current.isUpdateDownloading).toBe(false);
    expect(result.current.isUpdateReady).toBe(true);

    await act(async () => {
      await expect(result.current.prepareInstall(false)).resolves.toBe("deferred");
    });
    expect(result.current.isDebugUpdate).toBe(false);
    expect(result.current.isUpdateReady).toBe(false);
    expect(result.current.updateProgress).toBeNull();
    expect(result.current.isUpdateDownloading).toBe(false);
  });

  it("デバッグ表示を途中で破棄したら進捗も消え、タイマーで復活しない", async () => {
    vi.useFakeTimers();
    debugMock.mockResolvedValue(true);

    const { result } = renderHook(() => useAppUpdate());
    await act(async () => {});
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(result.current.updateProgress).toBe(20);
    expect(result.current.isUpdateDownloading).toBe(true);

    await act(async () => {
      await expect(result.current.prepareInstall(false)).resolves.toBe("deferred");
    });
    expect(result.current.isDebugUpdate).toBe(false);
    expect(result.current.updateProgress).toBeNull();
    expect(result.current.isUpdateDownloading).toBe(false);
    expect(result.current.isUpdateReady).toBe(false);

    // 破棄後にタイマーが残っていると、表示が勝手に戻ってしまいます。
    await act(async () => {
      vi.advanceTimersByTime(2500);
    });
    expect(result.current.updateProgress).toBeNull();
    expect(result.current.isUpdateDownloading).toBe(false);
    expect(result.current.isUpdateReady).toBe(false);
  });
});
