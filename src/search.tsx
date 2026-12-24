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
