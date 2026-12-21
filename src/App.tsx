import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { HStack } from "@astryxdesign/core/HStack";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { Slider } from "@astryxdesign/core/Slider";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { Theme } from "@astryxdesign/core/theme";
import { VStack } from "@astryxdesign/core/VStack";
import { mayoTheme } from "./themes/mayo.js";
import lightIcon from "./assets/light.svg";
import darkIcon from "./assets/dark.svg";
import resetIcon from "./assets/reset.svg";
import NoteListLoading from "./components/NoteListLoading";
import { useAppUpdate } from "./hooks/useAppUpdate";
import { useThemeMode } from "./hooks/useThemeMode";
import {
  MEMO_FONT_SCALE_MAX,
  MEMO_FONT_SCALE_MIN,
  MEMO_FONT_SCALE_STEP,
  useMemoFontScale,
} from "./hooks/useMemoFontScale";
import { renderSearchHighlights } from "./search";
import { useMemoSearch } from "./hooks/useMemoSearch";
import { useMemoDocument } from "./hooks/useMemoDocument";
import { useWindowLifecycle } from "./hooks/useWindowLifecycle";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import SearchToolbar from "./components/SearchToolbar";
import "./App.css";

const AppDialogs = lazy(() => import("./components/AppDialogs"));

// 絵文字や結合文字を見た目どおり1文字と数えます（memo.lengthだと絵文字が2文字になります）。
const graphemeSegmenter = new Intl.Segmenter("ja-JP", { granularity: "grapheme" });

function countCharacters(text: string): number {
  let count = 0;
  for (const _segment of graphemeSegmenter.segment(text)) count += 1;
  return count;
}
const NoteList = lazy(() => import("./components/NoteList"));
function App() {
  const [themeMode, changeThemeMode] = useThemeMode();
  const { fontScale, zoomIn, zoomOut, resetZoom, previewFontScale, commitFontScale } =
    useMemoFontScale();
  const [noteCountText, setNoteCountText] = useState("");
  const [currentPage, setCurrentPage] = useState<"memo" | "list">("memo");
  const memoInput = useRef<HTMLTextAreaElement>(null);
  const {
    memo,
    setMemo,
    filename,
    isDirty,
    isSaving,
    placeholder: memoPlaceholder,
    pendingAction,
    saveMemo,
    saveMemoAsNew,
    requestNewMemo,
    requestOpenNote,
    handleNoteDeleted,
    confirmPendingAction,
    cancelPendingAction,
  } = useMemoDocument({
    memoInput,
    onShowMemo: () => setCurrentPage("memo"),
    onOpenNote: (note, searchQuery) => {
      if (searchQuery) searchRef.current?.openSearchWithQuery(searchQuery, note.content);
    },
  });
  const {
    availableUpdate,
    isDebugUpdate,
    updateProgress,
    isUpdateDownloading,
    isUpdateReady,
    updateError,
    prepareInstall,
    installIfPending,
    cancelPendingInstall,
    dismissUpdateError,
  } = useAppUpdate();
  const memoEditorRef = useRef<HTMLElement>(null);
  const highlightLayerRef = useRef<HTMLElement>(null);
  const search = useMemoSearch(memo, {
    memoInput,
    memoEditor: memoEditorRef,
    highlightLayer: highlightLayerRef,
    fontScale,
  });
  // useMemoDocumentのコールバックから最新の検索操作を呼ぶためのrefです。
  const searchRef = useRef<typeof search | null>(null);
  searchRef.current = search;

  useEffect(() => {
    if (currentPage === "list") search.hideSearch();
    // searchオブジェクトは描画のたびに作り直されるため、依存には入れません。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPage]);
  const {
    isQuitDialogOpen,
    quitError,
    isDialogOpenRef,
    isListDialogOpenRef,
    onListDialogOpenChange,
    saveAndQuit,
    discardAndQuit,
    cancelQuit,
    installUpdate,
  } = useWindowLifecycle({
    memoInput,
    currentPage,
    isDirty,
    hasPendingAction: pendingAction !== null,
    saveMemo,
    prepareInstall,
    installIfPending,
    cancelPendingInstall,
  });

  useKeyboardShortcuts({
    currentPage,
    isDialogOpenRef,
    isListDialogOpenRef,
    onSearchKeyDown: search.handleSearchKeyDown,
    actions: {
      save: () => void saveMemo(),
      saveAsNew: () => void saveMemoAsNew(),
      create: requestNewMemo,
      toggleList: () => setCurrentPage((page) => (page === "memo" ? "list" : "memo")),
      find: () => {
        if (currentPage === "memo") {
          search.openSearch();
        } else {
          document.getElementById("note-search-input")?.focus();
        }
      },
      zoomIn,
      zoomOut,
      resetZoom,
      escape: () => {
        if (search.isSearchOpen) {
          search.closeSearch();
        } else if (currentPage === "list") {
          setCurrentPage("memo");
          memoInput.current?.focus();
        } else if (isTauri()) {
          void getCurrentWindow().hide();
        }
      },
    },
  });

  return (
    <Theme theme={mayoTheme} mode={themeMode}>
      <VStack
        as="main"
        className="app-shell"
        width="100%"
        minHeight="100vh"
        padding={4}
        hAlign="center"
        justify="center"
        gap={3}
        onMouseDown={(event) => {
          // カードの外側の空白を左クリックしたら、Escと同じくウィンドウを隠します。
          // ダイアログ表示中は誤って隠れないよう何もしません。
          if (
            event.button !== 0 ||
            event.target !== event.currentTarget ||
            document.querySelector("dialog[open]") !== null
          ) {
            return;
          }
          if (isTauri()) void getCurrentWindow().hide();
        }}
      >
        <Card width="100%" maxWidth="48rem">
          {currentPage === "memo" ? (
            <VStack gap={3}>
              <HStack gap={3} vAlign="center" justify="between">
                <HStack gap={2} vAlign="center">
                  <img className="mayo-logo" src="/icon-bg-512.png" alt="" />
                  <Text type="large" weight="bold">
                    Mayo
                  </Text>
                </HStack>
                <HStack gap={2} vAlign="center">
                  {(availableUpdate !== null || isDebugUpdate || updateError !== "") && (
                    <HStack className="update-header-status" gap={2} vAlign="center">
                      {(isUpdateDownloading || updateError) && (
                        <Text color="secondary" role={updateError ? "alert" : undefined}>
                          {updateError ? "更新を適用できませんでした" : "更新をダウンロード中"}
                        </Text>
                      )}
                      {isUpdateDownloading && (
                        <VStack className="update-progress-slot" gap={0}>
                          <ProgressBar
                            label="アップデートのダウンロード"
                            value={updateProgress ?? 0}
                            isIndeterminate={updateProgress === null}
                            isLabelHidden
                            hasValueLabel={updateProgress !== null}
                          />
                        </VStack>
                      )}
                      {isUpdateReady && (
                        <Button
                          label="更新する"
                          variant="primary"
                          onClick={() => void installUpdate()}
                        />
                      )}
                      {updateError && (
                        <Button label="閉じる" variant="secondary" onClick={dismissUpdateError} />
                      )}
                    </HStack>
                  )}
                  <Button
                    className="theme-toggle"
                    label={
                      themeMode === "light" ? "ダークモードに切り替え" : "ライトモードに切り替え"
                    }
                    isIconOnly
                    icon={<img src={themeMode === "light" ? lightIcon : darkIcon} alt="" />}
                    variant="secondary"
                    onClick={() => void changeThemeMode(themeMode === "light" ? "dark" : "light")}
                  />
                </HStack>
              </HStack>
              <HStack className="memo-file-heading" gap={2}>
                <HStack className="memo-file-info" gap={2} vAlign="end">
                  <Text>{filename ?? "新規メモ"}</Text>
                  {isDirty ? (
                    <Badge label="＊ 未保存" variant="red" />
                  ) : (
                    filename && <Badge label="✓ 保存済み" variant="success" />
                  )}
                </HStack>
                {search.isSearchOpen && <SearchToolbar search={search} />}
              </HStack>

              <VStack
                ref={memoEditorRef}
                className={`memo-editor-layer${search.isSearchOpen && search.matches.length > 0 ? " is-search-highlighting" : ""}`}
                style={{ "--memo-font-scale": fontScale / 100 } as React.CSSProperties}
                width="100%"
              >
                <TextArea
                  ref={memoInput}
                  controlClassName="memo-editor-control"
                  label="メモの内容"
                  isLabelHidden
                  rows={18}
                  value={memo}
                  onChange={setMemo}
                  onScroll={(event) => {
                    const layer = highlightLayerRef.current;
                    if (!layer) return;
                    layer.scrollTop = event.currentTarget.scrollTop;
                    layer.scrollLeft = event.currentTarget.scrollLeft;
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Tab") return;
                    event.preventDefault();
                    const input = memoInput.current;
                    if (!input) return;
                    // insertText経由で入れることで、通常入力と同じくundo履歴に乗ります。
                    if (!document.execCommand("insertText", false, "\t")) {
                      const start = input.selectionStart;
                      const end = input.selectionEnd;
                      setMemo(`${memo.slice(0, start)}\t${memo.slice(end)}`);
                      requestAnimationFrame(() => input.setSelectionRange(start + 1, start + 1));
                    }
                  }}
                  placeholder={memoPlaceholder}
                  hasSpellCheck={false}
                />
                {search.isSearchOpen && search.matches.length > 0 && (
                  <Text
                    ref={highlightLayerRef}
                    as="p"
                    className="memo-highlight-layer"
                    aria-hidden="true"
                  >
                    {renderSearchHighlights(memo, search.matches, search.selectedMatchIndex)}
                  </Text>
                )}
              </VStack>
            </VStack>
          ) : (
            <Suspense fallback={<NoteListLoading />}>
              <NoteList
                onOpenNote={requestOpenNote}
                onCreateNew={requestNewMemo}
                onNoteDeleted={handleNoteDeleted}
                onDialogOpenChange={onListDialogOpenChange}
                isSaving={isSaving}
                onCountTextChange={setNoteCountText}
              />
            </Suspense>
          )}
          <HStack className="app-footer" justify="between" vAlign="center" wrap="wrap">
            <Text color="secondary">
              {currentPage === "memo"
                ? `${countCharacters(memo).toLocaleString("ja-JP")} 文字`
                : noteCountText}
            </Text>
            {currentPage === "memo" && (
              <HStack gap={1} vAlign="center">
                <Button
                  className="memo-font-reset"
                  label="文字倍率を100%に戻す"
                  isIconOnly
                  icon={<img className="memo-search-icon" src={resetIcon} alt="" />}
                  variant="ghost"
                  size="sm"
                  onClick={resetZoom}
                />
                <Slider
                  label="文字倍率"
                  isLabelHidden
                  value={fontScale}
                  min={MEMO_FONT_SCALE_MIN}
                  max={MEMO_FONT_SCALE_MAX}
                  step={MEMO_FONT_SCALE_STEP}
                  valueDisplay="none"
                  width="6rem"
                  onChange={(value: number | [number, number]) => previewFontScale(value as number)}
                  onChangeEnd={(value: number | [number, number]) =>
                    commitFontScale(value as number)
                  }
                />
                <Text color="secondary" className="memo-font-scale-value">
                  {fontScale}%
                </Text>
              </HStack>
            )}
          </HStack>
        </Card>
        <Text className="blank-click-hint" color="secondary">
          空白部分をクリックして閉じる
        </Text>

        {(pendingAction !== null || isQuitDialogOpen) && (
          <Suspense fallback={null}>
            <AppDialogs
              pendingAction={pendingAction}
              onCancelPendingAction={cancelPendingAction}
              onConfirmPendingAction={confirmPendingAction}
              isQuitDialogOpen={isQuitDialogOpen}
              quitError={quitError}
              isSaving={isSaving}
              onSaveAndQuit={saveAndQuit}
              onDiscardAndQuit={discardAndQuit}
              onCancelQuit={cancelQuit}
            />
          </Suspense>
        )}
      </VStack>
    </Theme>
  );
}

export default App;
