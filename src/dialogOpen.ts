/**
 * 開いているダイアログがあるかをDOMで確認します。
 * AstryxのDialog/AlertDialogはネイティブの<dialog>要素を使うため、
 * この判定で全ダイアログを拾えます。状態のrefが追いつく前の
 * 一瞬や、将来ダイアログが増えた場合の安全網として使います。
 * DOM検索を伴うため、打鍵ごとのような高頻度経路では
 * 先にrefやキー種別で絞ってから呼んでください。
 */
export function hasOpenDialog(): boolean {
  return document.querySelector("dialog[open]") !== null;
}
