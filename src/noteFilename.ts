/**
 * ファイル名がMarkdownメモ（.md）かどうかを返します。
 * 一覧のMDバッジ、メモを開いたときのライブ表示判定、一覧検索語の
 * 引き継ぎで同じ判定を使うため、ここに一本化しています。
 */
export function isMarkdownFilename(filename: string): boolean {
  return filename.toLowerCase().endsWith(".md");
}
