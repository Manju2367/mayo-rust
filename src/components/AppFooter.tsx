import { memo } from "react";
import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/HStack";
import { Slider } from "@astryxdesign/core/Slider";
import { Text } from "@astryxdesign/core/Text";
import resetIcon from "../assets/reset.svg";
import {
  MEMO_FONT_SCALE_MAX,
  MEMO_FONT_SCALE_MIN,
  MEMO_FONT_SCALE_STEP,
} from "../hooks/useMemoFontScale";

interface AppFooterProps {
  currentPage: "memo" | "list";
  characterCount: number;
  noteCountText: string;
  hoveredLinkUrl: string | null;
  fontScale: number;
  onResetZoom: () => void;
  onPreviewFontScale: (scale: number) => void;
  onCommitFontScale: (scale: number) => void;
}

/**
 * カード下部のフッターです。左は文字数（メモ画面）か件数（リスト画面）と
 * ホバー中リンクのURL、右はメモ画面だけ文字倍率の操作を出します。
 * 補助UIのため、ボタンはTab順序から外します。
 * アップデート進捗のような無関係な再描画で作り直さないよう memo 化しています。
 */
const AppFooter = memo(function AppFooter({
  currentPage,
  characterCount,
  noteCountText,
  hoveredLinkUrl,
  fontScale,
  onResetZoom,
  onPreviewFontScale,
  onCommitFontScale,
}: AppFooterProps) {
  return (
    <HStack className="app-footer" justify="between" vAlign="center" wrap="wrap">
      <HStack className="app-footer-left" gap={2} vAlign="center">
        <Text color="secondary">
          {currentPage === "memo"
            ? `${characterCount.toLocaleString("ja-JP")} 文字`
            : noteCountText}
        </Text>
        {currentPage === "memo" && hoveredLinkUrl && (
          <span className="app-footer-link-url" title={hoveredLinkUrl}>
            {hoveredLinkUrl}
          </span>
        )}
      </HStack>
      {currentPage === "memo" && (
        <HStack gap={1} vAlign="center">
          <Button
            tabIndex={-1}
            className="memo-font-reset"
            label="文字倍率を100%に戻す"
            isIconOnly
            icon={<img className="memo-search-icon" src={resetIcon} alt="" />}
            variant="ghost"
            size="sm"
            onClick={onResetZoom}
          />
          {/* スライダーのつまみはAstryx側でtabIndexが固定され外せないため、
              Tabで到達しないようuseKeyboardShortcuts側で止めています。 */}
          <Slider
            label="文字倍率"
            isLabelHidden
            value={fontScale}
            min={MEMO_FONT_SCALE_MIN}
            max={MEMO_FONT_SCALE_MAX}
            step={MEMO_FONT_SCALE_STEP}
            valueDisplay="none"
            width="6rem"
            onChange={onPreviewFontScale}
            onChangeEnd={onCommitFontScale}
          />
          <Text color="secondary" className="memo-font-scale-value">
            {fontScale}%
          </Text>
        </HStack>
      )}
    </HStack>
  );
});

export default AppFooter;
