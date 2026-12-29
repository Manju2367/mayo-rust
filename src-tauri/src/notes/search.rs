//! 一覧の全文検索（タイトル・本文の部分一致とスニペット生成）です。

use super::visible_text::markdown_visible_text;
use super::{NoteSearchResult, SnippetSegment, scan_note_entries};
use std::borrow::Cow;
use std::fs;
use std::path::Path;

/// 検索語を半角・全角スペース区切りで分け、小文字化して返します。
fn search_terms(query: &str) -> Vec<String> {
    query
        .split_whitespace()
        .map(|term| term.chars().flat_map(char::to_lowercase).collect())
        .filter(|term: &String| !term.is_empty())
        .collect()
}

/// 一度だけ小文字化した検索対象です。
/// 小文字化で文字数が変わる文字（例: İ）でも、元の文字位置へ戻せるよう
/// 小文字化後の各文字が元の何文字目から来たかを保持します。
struct LoweredText {
    text: String,
    /// 小文字化後の各文字のバイト位置です。末尾に全体のバイト長を含みます。
    byte_offsets: Vec<usize>,
    /// 小文字化後の各文字に対応する、元の文字列での文字位置です。
    char_origins: Vec<usize>,
}

impl LoweredText {
    fn new(source: &str) -> Self {
        let mut text = String::with_capacity(source.len());
        let mut byte_offsets = Vec::new();
        let mut char_origins = Vec::new();
        for (origin, character) in source.chars().enumerate() {
            for lowered in character.to_lowercase() {
                byte_offsets.push(text.len());
                char_origins.push(origin);
                text.push(lowered);
            }
        }
        byte_offsets.push(text.len());
        Self {
            text,
            byte_offsets,
            char_origins,
        }
    }

    /// 元の文字列での文字位置 `from` 以降から検索語を探し、
    /// 元の文字列での文字単位の開始・終了位置を返します。
    fn find(&self, term: &str, from: usize) -> Option<(usize, usize)> {
        if term.is_empty() {
            return None;
        }
        // from の文字から始まる小文字化後の位置を求めます。
        let start_char = self.char_origins.partition_point(|origin| *origin < from);
        let mut search_byte = self.byte_offsets[start_char];
        loop {
            let found_byte = search_byte + self.text[search_byte..].find(term)?;
            let found_char = self
                .byte_offsets
                .partition_point(|offset| *offset < found_byte);
            let end_char = self
                .byte_offsets
                .partition_point(|offset| *offset < found_byte + term.len());
            // İ のように小文字化で複数文字になる文字は、その一部だけに
            // 一致しても採用しません。メモ内検索（正規表現の iu）では
            // İ は i に一致しないため、一覧検索だけ当たるずれを防ぎます。
            // 一致の開始・終了が元の文字の小文字化境界に揃う場合だけ採用します。
            let starts_at_boundary = found_char == 0
                || self.char_origins[found_char - 1] != self.char_origins[found_char];
            let ends_at_boundary = end_char == self.char_origins.len()
                || self.char_origins[end_char] != self.char_origins[end_char - 1];
            if starts_at_boundary && ends_at_boundary {
                let start = self.char_origins[found_char];
                let end = self.char_origins[end_char - 1] + 1;
                return Some((start, end));
            }
            // 境界に揃わない一致は飛ばし、次の文字から探し直します。
            search_byte = self.byte_offsets[found_char + 1];
        }
    }

    fn contains(&self, term: &str) -> bool {
        self.find(term, 0).is_some()
    }
}

/// 一致した行から、最初の一致箇所の前後15文字を切り取ってスニペットにします。
fn build_snippet(content: &str, terms: &[String]) -> Option<Vec<SnippetSegment>> {
    const CONTEXT_CHARS: usize = 15;
    for line in content.lines() {
        let lowered = LoweredText::new(line);
        let first_match = terms
            .iter()
            .filter_map(|term| lowered.find(term, 0))
            .min_by_key(|(start, _)| *start);
        let Some((match_start, match_end)) = first_match else {
            continue;
        };
        let chars: Vec<char> = line.chars().collect();

        let snippet_start = match_start.saturating_sub(CONTEXT_CHARS);
        let snippet_end = (match_end + CONTEXT_CHARS).min(chars.len());

        // 切り取り範囲内の全ての一致箇所を集め、重なりをまとめます。
        let mut ranges: Vec<(usize, usize)> = Vec::new();
        for term in terms {
            let mut from = snippet_start;
            while let Some((start, end)) = lowered.find(term, from) {
                if start >= snippet_end {
                    break;
                }
                ranges.push((start, end.min(snippet_end)));
                from = end;
            }
        }
        ranges.sort_unstable();
        let mut merged: Vec<(usize, usize)> = Vec::new();
        for range in ranges {
            match merged.last_mut() {
                Some(last) if range.0 <= last.1 => last.1 = last.1.max(range.1),
                _ => merged.push(range),
            }
        }

        let mut segments = Vec::new();
        if snippet_start > 0 {
            segments.push(SnippetSegment {
                text: "…".to_owned(),
                is_match: false,
            });
        }
        let mut cursor = snippet_start;
        for (start, end) in merged {
            if cursor < start {
                segments.push(SnippetSegment {
                    text: chars[cursor..start].iter().collect(),
                    is_match: false,
                });
            }
            segments.push(SnippetSegment {
                text: chars[start..end].iter().collect(),
                is_match: true,
            });
            cursor = end;
        }
        if cursor < snippet_end {
            segments.push(SnippetSegment {
                text: chars[cursor..snippet_end].iter().collect(),
                is_match: false,
            });
        }
        if snippet_end < chars.len() {
            segments.push(SnippetSegment {
                text: "…".to_owned(),
                is_match: false,
            });
        }
        return Some(segments);
    }
    None
}

/// ディレクトリ内のメモをタイトルと本文で検索します。
/// 全ての検索語を含むメモだけを、更新日時の新しい順で返します。
pub(super) fn search_notes_in_directory(
    directory: &Path,
    query: &str,
) -> Result<Vec<NoteSearchResult>, String> {
    let terms = search_terms(query);
    if terms.is_empty() {
        return Ok(Vec::new());
    }
    let mut results = Vec::new();

    for entry in scan_note_entries(directory)? {
        let filename = entry.filename;
        let title = LoweredText::new(&filename);
        // 全ての検索語がタイトルに一致する場合は、スニペットも付かないため
        // 本文を読む必要がありません。
        let all_terms_in_title = terms.iter().all(|term| title.contains(term));
        let snippet = if all_terms_in_title {
            None
        } else {
            // 読めないメモは検索対象から外し、他のメモの検索は続けます。
            let Ok(content) = fs::read_to_string(&entry.path) else {
                continue;
            };
            // .mdではライブ表示で見えている文字だけを検索対象にします。
            let searchable_content: Cow<'_, str> = if filename.to_ascii_lowercase().ends_with(".md")
            {
                Cow::Owned(markdown_visible_text(&content))
            } else {
                Cow::Borrowed(&content)
            };
            let body = LoweredText::new(&searchable_content);
            let matches_all = terms
                .iter()
                .all(|term| title.contains(term) || body.contains(term));
            if !matches_all {
                continue;
            }

            // タイトルに一致した場合は、通常のリスト表示のままにします。
            let title_matches = terms.iter().any(|term| title.contains(term));
            if title_matches {
                None
            } else {
                build_snippet(&searchable_content, &terms)
            }
        };

        results.push(NoteSearchResult {
            filename,
            updated_at: entry.updated_at,
            snippet,
        });
    }

    Ok(results)
}
