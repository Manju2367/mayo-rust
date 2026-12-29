/**
 * 循環する一覧で、現在位置から方向へ1つ進んだ位置を返します。
 * 端では反対側へ回り込みます。現在位置が範囲外（-1など、未選択）の
 * ときは、進む方向なら先頭、戻る方向なら末尾を返します。
 * 一覧が空のときは -1 を返します（呼び出し側で空を弾くのが基本です）。
 */
export function nextWrappedIndex(current: number, direction: -1 | 1, length: number): number {
  if (length <= 0) return -1;
  if (current < 0) return direction === 1 ? 0 : length - 1;
  return (current + direction + length) % length;
}
