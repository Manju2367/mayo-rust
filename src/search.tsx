import type { ReactNode } from "react";

/** メモ本文中の検索一致の範囲（UTF-16単位の開始・終了位置）です。 */
export interface SearchMatch {
  start: number;
  end: number;
}

/** Returns the UTF-16 ranges of case-insensitive matches in the memo text. */
export function findMatches(text: string, query: string): SearchMatch[] {
  if (query === "") return [];
  const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matcher = new RegExp(escapedQuery, "giu");
  return Array.from(text.matchAll(matcher), (match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
}

/** Renders matching text ranges as marks while preserving the memo's whitespace. */
export function renderSearchHighlights(
  text: string,
  matches: SearchMatch[],
  activeMatchIndex: number,
): ReactNode {
  const parts: ReactNode[] = [];
  let previousEnd = 0;

  matches.forEach((match, index) => {
    if (match.start > previousEnd) parts.push(text.slice(previousEnd, match.start));
    parts.push(
      <mark
        className="memo-search-highlight"
        data-active={index === activeMatchIndex}
        key={match.start}
      >
        {text.slice(match.start, match.end)}
      </mark>,
    );
    previousEnd = match.end;
  });

  if (previousEnd < text.length) parts.push(text.slice(previousEnd));
  return parts;
}
