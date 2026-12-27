import { HStack } from "@astryxdesign/core/HStack";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { VStack } from "@astryxdesign/core/VStack";
import arrowIcon from "../assets/arrow.svg";
import chevronIcon from "../assets/chevron.svg";
import closeIcon from "../assets/close.svg";
import replaceIcon from "../assets/replace.svg";
import replaceAllIcon from "../assets/replaceAll.svg";
import type { MemoSearch } from "../hooks/useMemoSearch";

interface SearchToolbarProps {
  search: MemoSearch;
}

/** 検索・置換のツールバーです。状態と操作は useMemoSearch が持ちます。 */
function SearchToolbar({ search }: SearchToolbarProps) {
  const {
    isReplaceOpen,
    searchQuery,
    replaceText,
    matches,
    selectedMatchIndex,
    closeSearch,
    changeSearchQuery,
    setReplaceText,
    toggleReplace,
    moveSearchMatch,
    replaceCurrentMatch,
    replaceAllMatches,
    refs,
  } = search;

  return (
    <VStack className={`memo-search-toolbar${isReplaceOpen ? " is-replace-open" : ""}`} gap={1}>
      <HStack className="memo-search-controls" gap={1} vAlign="center" wrap="wrap">
        <TextInput
          tabIndex={-1}
          ref={refs.searchInput}
          containerClassName="memo-search-input"
          size="sm"
          label="検索"
          isLabelHidden
          type="search"
          autoComplete="off"
          placeholder="検索"
          value={searchQuery}
          onChange={changeSearchQuery}
          onEnter={() => moveSearchMatch(1)}
        />
        <Text className="memo-search-count" color="secondary" aria-live="polite">
          {matches.length === 0 ? "一致なし" : `${selectedMatchIndex + 1} / ${matches.length}`}
        </Text>
        <Tooltip content="前へ" focusTrigger="never" touchTrigger="none">
          <IconButton
            tabIndex={-1}
            ref={refs.previousMatchButton}
            label="前へ"
            size="sm"
            icon={
              <img className="memo-search-icon memo-search-icon--previous" src={arrowIcon} alt="" />
            }
            variant="secondary"
            isDisabled={matches.length === 0}
            onClick={() => moveSearchMatch(-1)}
          />
        </Tooltip>
        <Tooltip content="次へ" focusTrigger="never" touchTrigger="none">
          <IconButton
            tabIndex={-1}
            ref={refs.nextMatchButton}
            label="次へ"
            size="sm"
            icon={
              <img className="memo-search-icon memo-search-icon--next" src={arrowIcon} alt="" />
            }
            variant="secondary"
            isDisabled={matches.length === 0}
            onClick={() => moveSearchMatch(1)}
          />
        </Tooltip>
        <Tooltip content="閉じる" focusTrigger="never" touchTrigger="none">
          <IconButton
            tabIndex={-1}
            ref={refs.closeSearchButton}
            label="閉じる"
            size="sm"
            icon={<img className="memo-search-icon" src={closeIcon} alt="" />}
            variant="secondary"
            onClick={closeSearch}
          />
        </Tooltip>
      </HStack>
      {isReplaceOpen && (
        <HStack className="memo-replace-controls" gap={1} vAlign="center" wrap="wrap">
          <TextInput
            tabIndex={-1}
            ref={refs.replaceInput}
            containerClassName="memo-replace-input"
            size="sm"
            label="置換後の文字列"
            isLabelHidden
            placeholder="置換後の文字列"
            autoComplete="off"
            value={replaceText}
            onChange={setReplaceText}
          />
          <Tooltip content="置換" focusTrigger="never" touchTrigger="none">
            <IconButton
              tabIndex={-1}
              ref={refs.replaceButton}
              label="置換"
              size="sm"
              icon={<img className="memo-search-icon" src={replaceIcon} alt="" />}
              variant="secondary"
              isDisabled={matches.length === 0}
              onClick={replaceCurrentMatch}
            />
          </Tooltip>
          <Tooltip content="すべて置換" focusTrigger="never" touchTrigger="none">
            <IconButton
              tabIndex={-1}
              ref={refs.replaceAllButton}
              label="すべて置換"
              size="sm"
              icon={<img className="memo-search-icon" src={replaceAllIcon} alt="" />}
              variant="secondary"
              isDisabled={matches.length === 0}
              onClick={replaceAllMatches}
            />
          </Tooltip>
        </HStack>
      )}
      <Tooltip
        content={isReplaceOpen ? "置換を閉じる" : "置換を開く"}
        focusTrigger="never"
        touchTrigger="none"
      >
        <IconButton
          tabIndex={-1}
          ref={refs.toggleReplaceButton}
          className="memo-replace-toggle"
          label={isReplaceOpen ? "置換を閉じる" : "置換を開く"}
          size="sm"
          icon={
            <img
              className={`memo-search-icon${isReplaceOpen ? " memo-search-icon--expanded" : ""}`}
              src={chevronIcon}
              alt=""
            />
          }
          variant="secondary"
          onClick={toggleReplace}
        />
      </Tooltip>
    </VStack>
  );
}

export default SearchToolbar;
