import { hiddenMarkdownRanges } from "./components/markdownElements";

/** メモ本文中の検索一致の範囲（UTF-16単位の開始・終了位置）です。 */
export interface SearchMatch {
  start: number;
  end: number;
}

/** 一致がないことを表す共有の空配列です。毎描画で新しい配列を作らないために使います。 */
export const EMPTY_MATCHES: SearchMatch[] = [];

/**
 * 検索語を空白区切りの語に分けます。一覧検索とメモ内検索への引き継ぎで
 * 同じ分け方を使うため、ここに一本化しています。
 */
export function splitSearchTerms(query: string): string[] {
  return query.split(/\s+/u).filter((term) => term !== "");
}

/**
 * メモ本文中の、大文字小文字を区別しない一致範囲をUTF-16位置で返します。
 * markdownがtrueのときは、ライブ表示で隠れている記号に触れる一致を除きます。
 * 隠れる範囲の判定は表示側と共通の markdownElements に一本化しています。
 */
export function findMatches(text: string, query: string, markdown = false): SearchMatch[] {
  if (query === "") return EMPTY_MATCHES;
  const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matcher = new RegExp(escapedQuery, "giu");
  const matches = Array.from(text.matchAll(matcher), (match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
  if (!markdown) return matches;
  // 一致も隠し範囲も開始位置順に並ぶため、二ポインタで照合します。
  const hidden = hiddenMarkdownRanges(text).sort((a, b) => a.from - b.from);
  let hiddenIndex = 0;
  return matches.filter((match) => {
    while (hiddenIndex < hidden.length && hidden[hiddenIndex].to <= match.start) {
      hiddenIndex += 1;
    }
    const range = hidden[hiddenIndex];
    return !range || range.from >= match.end;
  });
}
