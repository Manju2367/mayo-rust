//! 先頭行からファイル名のタイトルを決める処理です。

use super::is_reserved_stem;
use super::visible_text::markdown_visible_text;
use std::time::{SystemTime, UNIX_EPOCH};

/// 空の先頭行に使う、衝突しにくい時刻ベースのタイトルを作成します。
fn timestamp_title() -> String {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    format!("メモ-{timestamp}")
}

/// Markdownの先頭行から、記号を除いた平文を取り出します。
/// 対象はライブ表示する記法（見出し・リスト・チェックボックス・太字・
/// インラインコード・リンク）だけで、成立していない記号はそのまま残します。
pub(super) fn markdown_plain_text(first_line: &str) -> String {
    // タイトルも表示テキストと同じ判定で平文にします。別実装にすると
    // - [] やタブ区切り、画像、コード内の記号などで表示とずれるためです。
    markdown_visible_text(first_line).trim().to_owned()
}

/// 先頭行からファイル名のタイトルを決めます。
/// .mdのときだけMarkdown記号を除いた平文を使い、.txtは従来通りです。
pub(super) fn title_for_first_line(first_line: &str, extension: &str) -> String {
    if extension == "md" {
        title_from_first_line(&markdown_plain_text(first_line))
    } else {
        title_from_first_line(first_line)
    }
}

/// 先頭行を旧Mayoと同じ禁止文字・予約語・長さの規則でタイトルにします。
fn title_from_first_line(first_line: &str) -> String {
    let mut title: String = first_line
        .chars()
        .filter(|character| {
            !matches!(
                character,
                '\n' | '\r' | '\t' | '/' | '?' | '<' | '>' | '\\' | ':' | '*' | '|' | '"'
            )
        })
        .collect();
    title = title.trim_end_matches(['.', ' ']).to_owned();

    if title.trim().is_empty() {
        return timestamp_title();
    }

    if is_reserved_stem(&title) {
        title.push('_');
    }

    if title.encode_utf16().count() > 20 {
        let mut shortened = String::new();
        let mut code_units = 0;
        for character in title.chars() {
            let character_length = character.len_utf16();
            if code_units + character_length > 19 {
                break;
            }
            shortened.push(character);
            code_units += character_length;
        }
        shortened.push('…');
        title = shortened;
    }

    title
}

/// 本文タイトルに連番を付けた既存ファイル名かを判定します。
pub(super) fn is_numbered_copy(filename_stem: &str, title: &str) -> bool {
    let Some(number) = filename_stem
        .strip_prefix(title)
        .and_then(|suffix| suffix.strip_prefix(" ("))
        .and_then(|suffix| suffix.strip_suffix(')'))
    else {
        return false;
    };

    !number.is_empty()
        && number.chars().all(|character| character.is_ascii_digit())
        && number.parse::<u64>().is_ok_and(|number| number > 0)
}
