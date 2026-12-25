<div align="center">

<img src="public/icon-bg-512.png" alt="Mayoのアイコン" width="128">

# Mayo

**マヨわずメモれる。**

Windows 11向けのクイックメモアプリ。<br>
ショートカットでさっと開いて、書いて、また作業に戻れる。

[ダウンロード](https://github.com/Manju2367/mayo-rust/releases/latest) · [不具合を報告](https://github.com/Manju2367/mayo-rust/issues)

</div>

## キーボードショートカット

| キー                    | 動作                                    |
| ----------------------- | --------------------------------------- |
| `Ctrl + Alt + M`        | Mayoを表示／隠す                        |
| `Ctrl + S`              | メモを保存                              |
| `Ctrl + Shift + S`      | メモを新規保存                          |
| `Ctrl + N`              | 新しいメモを作成                        |
| `Ctrl + F`              | 文字列を検索／一覧ではメモを検索        |
| `Ctrl + L`              | メモ一覧と編集画面を切り替え            |
| `Ctrl + Shift + M`      | Markdown表示と生テキスト表示を切替      |
| `Ctrl + B`              | 選択範囲を太字にする／外す（.md）       |
| `Tab` / `Shift + Tab`   | リストのインデントを増やす／戻す（.md） |
| `Shift + Enter`         | リスト項目の続き行を入れる（.md）       |
| `Backspace`             | 本文先頭でリストを解除する（.md）       |
| `Ctrl + クリック`       | リンクをブラウザで開く（.md）           |
| `Ctrl + +` / `Ctrl + -` | メモ本文の文字を拡大／縮小              |
| `Ctrl + 0`              | メモ本文の文字倍率を戻す                |
| `Esc`                   | 編集画面を隠す／一覧からメモに戻る      |
| `↑` / `↓`、`Enter`      | 一覧でメモを選んで開く                  |
| `Ctrl + D` / `Delete`   | 選択中のメモを確認して削除              |
| `Ctrl + Shift + D`      | 選択中のメモを確認せず削除              |

## インストール

[最新リリース](https://github.com/Manju2367/mayo-rust/releases/latest)からWindows用インストーラー（`.exe`）をダウンロードして実行してください。

画面の空白部分をクリックすると、Mayoを隠せます。

Windows起動時に自動で起動させたい場合は、タスクトレイのMayoアイコンを右クリックし、「Windows起動時に自動起動」にチェックを入れてください。

## フォント

本文にはM PLUS 2 Medium、見出しやUIの太字とMarkdownの太字にはM PLUS 2 ExtraBoldを使っています。どちらもリポジトリに同梱しています。ライセンスはSIL Open Font License 1.1で、`public/MPLUS2-OFL.txt` に同梱しています。
