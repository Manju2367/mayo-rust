//! Markdownライブ表示で見えている文字だけを取り出す処理です。
//! 表示・メモ内検索（lezer）との契約は共通フィクスチャで担保します。

#[derive(Clone)]
struct ListContext {
    /// 行頭インデントの文字数です。
    indent_len: usize,
    /// 本文開始位置（インデント＋記号幅）です。
    marker_len: usize,
    /// 入れ子として受け付ける字下げ幅の基準です。
    /// チェックボックスでは記号部分（- ）までで、[ ] は含みません。
    cap_base: usize,
    /// 番号リストかどうかです。
    ordered: bool,
}

/// HTMLブロックの終わり方です。
enum HtmlBlockEnd {
    /// 空行で終わります。
    BlankLine,
    /// 指定タグの閉じタグで終わります。
    ClosingTag(String),
    /// 指定文字列を含む行で終わります。
    Marker(&'static str),
}

/// Markdownライブ表示で見えている文字だけを取り出します。
/// 一覧検索では、隠れている記号（見出しの#、太字の**、箇条書きや
/// チェックボックスの記号、リンクのURL部分など）だけの一致を
/// ヒットとして数えないために使います。リスト記号は種類によらず
/// 構造として除き、描画しない記法（コードブロック・表・画像など）は
/// 生テキストのまま残します。
/// リスト項目かどうかの判定は、表示・メモ内検索（lezer）に揃えます。
/// フェンス／HTMLブロック内、深すぎる字下げ、段落を割り込めない番号、
/// 区切り線、10桁以上の番号は生テキストとして扱います。
pub(super) fn markdown_visible_text(content: &str) -> String {
    let mut visible_lines = Vec::new();
    // 続き行判定のためのリスト文脈です。
    let mut list_stack: Vec<ListContext> = Vec::new();
    // 入れ子項目を受け付けるための親文脈です。通常行や生テキスト行を
    // 挟んでも、項目の中の段落が続いている間は残します。
    let mut parent_stack: Vec<ListContext> = Vec::new();
    // 空行を挟んだかどうかです。続き行の判定には使いません。
    let mut separated_by_blank = false;
    let mut after_blank = false;
    // 段落が開いているかどうかです。番号リストの割り込み判定に使います。
    let mut paragraph_open = false;
    let mut fence: Option<(char, usize)> = None;
    let mut html_block: Option<HtmlBlockEnd> = None;
    // 引用の遅延継続（> のない続き行も引用の中身）かどうかです。
    let mut quote_open = false;
    // 表の中身（区切り行の後ろ）かどうかです。空行で終わります。
    let mut table_open = false;

    let lines: Vec<&str> = content.lines().collect();
    for (index, line) in lines.iter().enumerate() {
        let line = *line;
        let trimmed = line.trim_start();
        // コードブロックの中身は生テキストのまま表示されます。
        if let Some((fence_char, fence_len)) = fence {
            visible_lines.push(line.to_owned());
            let closing = trimmed.chars().take_while(|c| *c == fence_char).count();
            if closing >= fence_len && trimmed[closing..].trim().is_empty() {
                fence = None;
            }
            paragraph_open = false;
            continue;
        }
        // HTMLブロックの中身も生テキストのまま表示されます。
        if let Some(end) = &html_block {
            visible_lines.push(line.to_owned());
            let finished = match end {
                HtmlBlockEnd::BlankLine => line.trim().is_empty(),
                HtmlBlockEnd::ClosingTag(tag) => {
                    line.to_ascii_lowercase().contains(&format!("</{tag}"))
                }
                HtmlBlockEnd::Marker(marker) => line.contains(marker),
            };
            if finished {
                html_block = None;
                paragraph_open = false;
                after_blank = line.trim().is_empty();
                separated_by_blank = after_blank;
            }
            continue;
        }
        let fence_indent = line.chars().take_while(|c| *c == ' ').count();
        let fence_rest = &line[fence_indent..];
        let fence_char = fence_rest.chars().next().filter(|c| *c == '`' || *c == '~');
        if let Some(fence_char) = fence_char {
            let fence_len = fence_rest.chars().take_while(|c| *c == fence_char).count();
            // タブ字下げはコードブロック側の扱いで、フェンスにはなりません。
            // バッククォートのフェンスは情報文字列に ` を含められません。
            let info = &fence_rest[fence_len..];
            if fence_len >= 3 && fence_indent <= 3 && !(fence_char == '`' && info.contains('`')) {
                // 項目の中のフェンスでは項目の文脈を閉じません。
                if fence_indent == 0 || parent_stack.is_empty() {
                    list_stack.clear();
                    parent_stack.clear();
                }
                fence = Some((fence_char, fence_len));
                visible_lines.push(line.to_owned());
                paragraph_open = false;
                after_blank = false;
                continue;
            }
        }
        if let Some(end) = html_block_start(line, paragraph_open) {
            // 項目の中のHTMLブロックでは項目の文脈を閉じません。
            let indent_len = line.chars().take_while(|c| *c == ' ').count();
            if indent_len == 0 || parent_stack.is_empty() {
                list_stack.clear();
                parent_stack.clear();
            }
            // 開始行で終わる形（<!-- ... --> など）は状態を持ち越しません。
            let finished_on_start_line = match &end {
                HtmlBlockEnd::BlankLine => false,
                HtmlBlockEnd::ClosingTag(tag) => {
                    line.to_ascii_lowercase().contains(&format!("</{tag}"))
                }
                HtmlBlockEnd::Marker(marker) => {
                    line[marker.len().min(line.len())..].contains(marker)
                }
            };
            if !finished_on_start_line {
                html_block = Some(end);
            }
            visible_lines.push(line.to_owned());
            paragraph_open = false;
            after_blank = false;
            continue;
        }
        // 表は描画しないため生テキストのままにします。見出し行の次が
        // 区切り行のときだけ表で、単独の | で始まる行は通常の段落です。
        // 表の本体は空行まで続きます。
        let next_is_table_delimiter = lines
            .get(index + 1)
            .is_some_and(|next| is_table_delimiter(next));
        // 見出しやリストなど別のブロックが始まれば表は終わります。
        let interrupts_table = strip_heading_marker(line).is_some()
            || parse_visible_list_line(line).is_some()
            || is_thematic_break(line);
        if table_open && !line.trim().is_empty() && !interrupts_table {
            visible_lines.push(line.to_owned());
            paragraph_open = false;
            after_blank = false;
            continue;
        }
        if line.contains('|') && next_is_table_delimiter {
            let indent_len = line.chars().take_while(|c| *c == ' ').count();
            if indent_len == 0 || parent_stack.is_empty() {
                list_stack.clear();
                parent_stack.clear();
            }
            table_open = true;
            quote_open = false;
            paragraph_open = false;
            after_blank = false;
            visible_lines.push(line.to_owned());
            continue;
        }
        table_open = false;
        // 引用は対象記法外のため、中のリストも含めて生テキストにします。
        // > のない続き行（遅延継続）も引用の中身として生テキストにします。
        // ただしリスト項目は引用を割り込んで外に出ます。
        let quote_indent = line.chars().take_while(|c| *c == ' ').count();
        let is_quote_line = quote_indent <= 3 && line[quote_indent..].starts_with('>');
        let interrupts_quote = strip_heading_marker(line).is_some()
            || parse_visible_list_line(line).is_some_and(|list| {
                list.number
                    .is_none_or(|(number, digits)| number == 1 && digits == 1)
            });
        if is_quote_line || (quote_open && !line.trim().is_empty() && !interrupts_quote) {
            if quote_indent == 0 || parent_stack.is_empty() {
                list_stack.clear();
                parent_stack.clear();
            }
            visible_lines.push(line.to_owned());
            quote_open = true;
            paragraph_open = true;
            after_blank = false;
            continue;
        }
        quote_open = false;
        // Setext見出しの下線と参照リンク定義は段落を閉じます。
        // 後ろの 2. 項目 は段落の続きではなくリストになります。
        if is_setext_underline(line) && paragraph_open || is_link_reference_definition(line) {
            visible_lines.push(line.to_owned());
            list_stack.clear();
            parent_stack.clear();
            separated_by_blank = false;
            after_blank = false;
            paragraph_open = false;
            continue;
        }
        // 区切り線は生テキストのままにし、リストの文脈を閉じます。
        if is_thematic_break(line) {
            visible_lines.push(line.to_owned());
            list_stack.clear();
            parent_stack.clear();
            separated_by_blank = false;
            after_blank = false;
            paragraph_open = false;
            continue;
        }

        if line.trim().is_empty() {
            quote_open = false;
            table_open = false;
            // 空の続き行（スペースだけ）も続き行として扱い、インデントを除きます。
            let indent = line.chars().take_while(|c| *c == ' ').count();
            let context_index = if indent > 0 && !separated_by_blank {
                find_continuation_context(&list_stack, indent)
            } else {
                None
            };
            if let Some(context_index) = context_index
                && line[indent..].chars().all(|c| c == ' ' || c == '\t')
            {
                list_stack.truncate(context_index + 1);
                parent_stack = list_stack.clone();
                separated_by_blank = false;
                after_blank = false;
                paragraph_open = false;
                visible_lines.push(line[indent..].to_owned());
            } else {
                separated_by_blank = true;
                after_blank = true;
                paragraph_open = false;
                visible_lines.push(line.to_owned());
            }
            continue;
        }

        if let Some(visible) = strip_heading_marker(line) {
            // リストの続き行の見出しは、続き行インデントも隠れています。
            let indent = line.chars().take_while(|c| *c == ' ').count();
            let visible = if indent > 0
                && !separated_by_blank
                && find_continuation_context(&list_stack, indent).is_some()
            {
                visible[indent..].to_owned()
            } else {
                visible
            };
            visible_lines.push(visible_inline_markdown(&visible));
            list_stack.clear();
            parent_stack.clear();
            separated_by_blank = false;
            after_blank = false;
            paragraph_open = false;
            continue;
        }
        // 項目の中で深く字下げされた見出しも、記号だけが隠れています。
        // 続き行の位置に合う場合は、続き行インデントも隠れています。
        let heading_indent = line.chars().take_while(|c| *c == ' ').count();
        if heading_indent >= 4
            && !parent_stack.is_empty()
            && let Some(visible) = strip_heading_marker(&line[heading_indent..])
        {
            let context_index = if separated_by_blank {
                None
            } else {
                find_continuation_context(&list_stack, heading_indent)
            };
            if let Some(context_index) = context_index {
                list_stack.truncate(context_index + 1);
                parent_stack = list_stack.clone();
                visible_lines.push(visible_inline_markdown(&visible));
            } else {
                visible_lines.push(format!(
                    "{}{}",
                    &line[..heading_indent],
                    visible_inline_markdown(&visible)
                ));
            }
            separated_by_blank = false;
            after_blank = false;
            paragraph_open = false;
            continue;
        }

        if let Some(list) = parse_visible_list_line(line) {
            if !accept_visible_list_line(&list, &parent_stack, paragraph_open) {
                // リストとして成立していない行は生テキストです。
                // 段落の続きなら記号以外のインライン記法は表示通り除き、
                // コードブロックならそのまま残します。
                let deep_code = list.indent_width >= 4 && !paragraph_open;
                visible_lines.push(if deep_code {
                    line.to_owned()
                } else {
                    visible_inline_markdown(line)
                });
                list_stack.clear();
                separated_by_blank = false;
                after_blank = false;
                paragraph_open = true;
                continue;
            }
            while parent_stack
                .last()
                .is_some_and(|context| context.indent_len >= list.indent_len)
            {
                parent_stack.pop();
            }
            parent_stack.push(ListContext {
                indent_len: list.indent_len,
                marker_len: list.marker_len,
                cap_base: list.cap_base,
                ordered: list.number.is_some(),
            });
            list_stack = parent_stack.clone();
            separated_by_blank = false;
            after_blank = false;
            paragraph_open = true;
            let content =
                strip_heading_marker(&list.content).unwrap_or_else(|| list.content.clone());
            visible_lines.push(visible_inline_markdown(&content));
            continue;
        }

        let indent = line.chars().take_while(|c| *c == ' ').count();
        if indent > 0
            && !separated_by_blank
            && let Some(context_index) = find_continuation_context(&list_stack, indent)
        {
            list_stack.truncate(context_index + 1);
            parent_stack = list_stack.clone();
            separated_by_blank = false;
            after_blank = false;
            paragraph_open = true;
            visible_lines.push(visible_inline_markdown(&line[indent..]));
            continue;
        }

        // 通常行です。空行の後ろならリストの文脈は閉じていますが、
        // 項目の中の段落の続きなら、入れ子項目の親文脈は残します。
        let indent_len = line.chars().take_while(|c| *c == ' ' || *c == '\t').count();
        let deep_indent = indent_width(&line[..indent_len]) >= 4;
        let deep_code = deep_indent && parent_stack.is_empty() && !paragraph_open;
        if after_blank {
            parent_stack.clear();
        }
        list_stack.clear();
        separated_by_blank = false;
        paragraph_open = paragraph_open || is_paragraph_line(line);
        after_blank = false;
        visible_lines.push(if deep_code {
            line.to_owned()
        } else {
            visible_inline_markdown(line)
        });
    }
    visible_lines.join("\n")
}

/// リストのインデント1段分のスペース数です（フロント側と揃えます）。
const LIST_INDENT_SPACES: usize = 2;

/// 続き行の位置に合うリスト文脈を探します（本文開始位置か、そこから1段単位で深い位置）。
fn find_continuation_context(stack: &[ListContext], indent: usize) -> Option<usize> {
    stack.iter().rposition(|context| {
        indent >= context.marker_len
            && (indent - context.marker_len).is_multiple_of(LIST_INDENT_SPACES)
    })
}

/// リスト行として成立するかどうかを判定します。
/// 深すぎる字下げはコードブロック・段落の続きとして生テキストにし、
/// 番号リストは段落を割り込める場合（1から始まる、同じ段の番号リストの
/// 続き、番号リストの入れ子など）だけ受け付けます。
fn accept_visible_list_line(
    list: &VisibleListLine,
    parent_stack: &[ListContext],
    paragraph_open: bool,
) -> bool {
    let candidate = parent_stack
        .iter()
        .rev()
        .find(|context| context.indent_len < list.indent_len);
    if list.indent_width >= 4 {
        match candidate {
            None => return false,
            Some(parent) if list.indent_width > parent.cap_base + 3 => return false,
            _ => {}
        }
    }
    if let Some((number, digits)) = list.number
        && paragraph_open
        && !(number == 1 && digits == 1)
    {
        // 同じ段の番号リストの続き（区切り文字が変わる場合も含む）です。
        if parent_stack
            .iter()
            .rev()
            .find(|context| context.indent_len == list.indent_len)
            .is_some_and(|context| context.ordered)
        {
            return true;
        }
        // 番号リストの入れ子です。同じ段に箇条書きがある場合は除きます。
        if candidate.is_some_and(|context| context.ordered) {
            return !parent_stack
                .last()
                .is_some_and(|context| context.indent_len == list.indent_len && !context.ordered);
        }
        // 入れ子の番号リストから浅い段へ戻る場合です。
        if parent_stack
            .last()
            .is_some_and(|context| context.indent_len > list.indent_len && context.ordered)
        {
            return true;
        }
        return false;
    }
    true
}

/// 区切り線（- - - など）かどうかを返します。
fn is_thematic_break(line: &str) -> bool {
    // 深い字下げでも、項目の中では区切り線として扱います。
    // 親のない場合はコードブロックですが、生テキストである点は同じです。
    let mut marks = line.chars().filter(|c| *c != ' ' && *c != '\t');
    let Some(first) = marks.next() else {
        return false;
    };
    matches!(first, '-' | '*' | '_')
        && marks.all(|c| c == first)
        && line.chars().filter(|c| *c == first).count() >= 3
}

/// HTMLブロックの開始行なら、その終わり方を返します。
/// 段落の途中では、ブロックタグ以外のタグはHTMLブロックになりません。
fn html_block_start(line: &str, paragraph_open: bool) -> Option<HtmlBlockEnd> {
    let indent_len = line.chars().take_while(|c| *c == ' ').count();
    if indent_len > 3 {
        return None;
    }
    let rest = &line[indent_len..];
    if rest.starts_with("<!--") {
        return Some(HtmlBlockEnd::Marker("-->"));
    }
    if rest.starts_with("<?") {
        return Some(HtmlBlockEnd::Marker("?>"));
    }
    if rest.starts_with("<![CDATA[") {
        return Some(HtmlBlockEnd::Marker("]]>"));
    }
    if rest.starts_with("<!")
        && rest[2..]
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_uppercase())
    {
        return Some(HtmlBlockEnd::Marker(">"));
    }
    let after_open = rest.strip_prefix('<')?;
    let closing = after_open.starts_with('/');
    let tag_source = after_open.strip_prefix('/').unwrap_or(after_open);
    let tag_len = tag_source
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '-')
        .count();
    if tag_len == 0
        || !tag_source
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic())
    {
        return None;
    }
    let tag = tag_source[..tag_len].to_ascii_lowercase();
    let after_tag = &tag_source[tag_len..];
    if !(after_tag.is_empty()
        || after_tag.starts_with([' ', '\t', '>'])
        || after_tag.starts_with("/>"))
    {
        return None;
    }
    if !closing && matches!(tag.as_str(), "pre" | "script" | "style" | "textarea") {
        return Some(HtmlBlockEnd::ClosingTag(tag));
    }
    const BLOCK_TAGS: &[&str] = &[
        "address",
        "article",
        "aside",
        "base",
        "basefont",
        "blockquote",
        "body",
        "caption",
        "center",
        "col",
        "colgroup",
        "dd",
        "details",
        "dialog",
        "dir",
        "div",
        "dl",
        "dt",
        "fieldset",
        "figcaption",
        "figure",
        "footer",
        "form",
        "frame",
        "frameset",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "head",
        "header",
        "hr",
        "html",
        "iframe",
        "legend",
        "li",
        "link",
        "main",
        "menu",
        "menuitem",
        "nav",
        "noframes",
        "ol",
        "optgroup",
        "option",
        "p",
        "param",
        "search",
        "section",
        "summary",
        "table",
        "tbody",
        "td",
        "tfoot",
        "th",
        "thead",
        "title",
        "tr",
        "track",
        "ul",
    ];
    if BLOCK_TAGS.contains(&tag.as_str()) {
        return Some(HtmlBlockEnd::BlankLine);
    }
    // ブロックタグ以外は、タグだけで行が終わる場合だけHTMLブロックです。
    if !paragraph_open && rest.trim_end().ends_with('>') && !rest[1..].contains('<') {
        return Some(HtmlBlockEnd::BlankLine);
    }
    None
}

/// 見出し記号と前後の空白を除きます。見出しでなければNoneを返します。
/// 隠れるのは記号と、その後ろの半角スペース（タブは残ります）と、
/// 閉じ記号の前後です。字下げは表示上も残るため、そのまま残します。
fn strip_heading_marker(line: &str) -> Option<String> {
    let indent = line.chars().take_while(|c| *c == ' ').count();
    if indent > 3 {
        return None;
    }
    let rest = &line[indent..];
    let marks = rest.chars().take_while(|c| *c == '#').count();
    if !(1..=6).contains(&marks) {
        return None;
    }
    let after = &rest[marks..];
    if !after.is_empty() && !after.starts_with([' ', '\t']) {
        return None;
    }
    // 記号の後ろの半角スペースだけが隠れ、タブは表示に残ります。
    let content = after.trim_start_matches(' ');
    // 閉じ記号（空白の後ろの#の連続）も隠れています。
    // 閉じ記号の後ろの空白は表示に残ります。
    let trailing_spaces = content.len() - content.trim_end_matches(' ').len();
    let body = &content[..content.len() - trailing_spaces];
    let closing = body.chars().rev().take_while(|c| *c == '#').count();
    let body = if closing > 0
        && (closing == body.len() || body[..body.len() - closing].ends_with([' ', '\t']))
    {
        body[..body.len() - closing].trim_end_matches([' ', '\t'])
    } else {
        body
    };
    Some(format!(
        "{}{}{}",
        &line[..indent],
        body,
        &content[content.len() - trailing_spaces..]
    ))
}

/// 表の区切り行（---|--- など）かどうかを返します。
fn is_table_delimiter(line: &str) -> bool {
    let trimmed = line.trim();
    if !trimmed.contains('-') {
        return false;
    }
    let body = trimmed
        .strip_prefix('|')
        .unwrap_or(trimmed)
        .strip_suffix('|')
        .unwrap_or(trimmed.strip_prefix('|').unwrap_or(trimmed));
    !body.is_empty()
        && body.split('|').all(|cell| {
            let cell = cell.trim();
            let cell = cell.strip_prefix(':').unwrap_or(cell);
            let cell = cell.strip_suffix(':').unwrap_or(cell);
            !cell.is_empty() && cell.chars().all(|c| c == '-')
        })
}

/// Setext見出しの下線（=== や --- の行）かどうかを返します。
fn is_setext_underline(line: &str) -> bool {
    let indent = line.chars().take_while(|c| *c == ' ').count();
    if indent > 3 {
        return false;
    }
    let rest = line[indent..].trim_end();
    !rest.is_empty() && (rest.chars().all(|c| c == '=') || rest.chars().all(|c| c == '-'))
}

/// 参照リンク定義（[id]: URL）の行かどうかを返します。
fn is_link_reference_definition(line: &str) -> bool {
    let indent = line.chars().take_while(|c| *c == ' ').count();
    if indent > 3 {
        return false;
    }
    let rest = &line[indent..];
    let Some(after_open) = rest.strip_prefix('[') else {
        return false;
    };
    let Some(close) = after_open.find("]:") else {
        return false;
    };
    if close == 0 {
        return false;
    }
    let destination = after_open[close + 2..].trim_start();
    !destination.is_empty() && !destination.starts_with('[')
}

/// 行頭の空白を表示幅に直します（タブは次の4の倍数まで進みます）。
fn indent_width(indent: &str) -> usize {
    let mut width = 0;
    for character in indent.chars() {
        width += if character == '\t' {
            4 - (width % 4)
        } else {
            1
        };
    }
    width
}

/// 段落として扱う行かどうかを返します。
fn is_paragraph_line(line: &str) -> bool {
    let indent_len = line.chars().take_while(|c| *c == ' ' || *c == '\t').count();
    if indent_width(&line[..indent_len]) >= 4 {
        return false;
    }
    if strip_heading_marker(line).is_some() {
        return false;
    }
    let trimmed = line.trim();
    let fence_char = trimmed.chars().next().filter(|c| *c == '`' || *c == '~');
    if let Some(fence_char) = fence_char
        && trimmed.chars().take_while(|c| *c == fence_char).count() >= 3
    {
        return false;
    }
    // 区切り線（--- など）は段落ではありません。
    !is_thematic_break(line)
}

/// 表示テキスト化のためのリスト行の分解です。
struct VisibleListLine {
    indent_len: usize,
    indent_width: usize,
    marker_len: usize,
    /// 入れ子として受け付ける字下げ幅の基準です。
    cap_base: usize,
    /// 番号リストの番号と桁数です。
    number: Option<(usize, usize)>,
    content: String,
}

/// リスト行なら分解します。リスト記号は種類によらず構造として除き、
/// 本文だけを残します。
/// 「*」や「+」の箇条書きはライブ表示の対象外で生テキストのままのため、
/// ここではリストとして扱いません。番号は1〜9桁までです。
fn parse_visible_list_line(line: &str) -> Option<VisibleListLine> {
    let indent_len = line.chars().take_while(|c| *c == ' ' || *c == '\t').count();
    let rest = &line[indent_len..];

    if let Some(after_bullet) = rest.strip_prefix('-') {
        let spaces = after_bullet
            .chars()
            .take_while(|c| *c == ' ' || *c == '\t')
            .count();
        if spaces == 0 {
            return None;
        }
        let mut content = &after_bullet[spaces..];
        // チェックボックス（[ ] / [x] / [] の後に空白）も隠れています。
        for marker in ["[ ]", "[x]", "[X]", "[]"] {
            if let Some(after_task) = content.strip_prefix(marker) {
                let task_spaces = after_task
                    .chars()
                    .take_while(|c| *c == ' ' || *c == '\t')
                    .count();
                if task_spaces > 0 {
                    content = &after_task[task_spaces..];
                }
                break;
            }
        }
        return Some(VisibleListLine {
            indent_len,
            indent_width: indent_width(&line[..indent_len]),
            marker_len: line.len() - content.len(),
            cap_base: indent_len + 1 + spaces,
            number: None,
            content: content.to_owned(),
        });
    }

    let digits = rest.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits == 0 || digits > 9 {
        return None;
    }
    let after_digits = &rest[digits..];
    let delimiter = after_digits
        .chars()
        .next()
        .filter(|c| *c == '.' || *c == ')')?;
    let after_delimiter = &after_digits[delimiter.len_utf8()..];
    let spaces = after_delimiter
        .chars()
        .take_while(|c| *c == ' ' || *c == '\t')
        .count();
    if spaces == 0 {
        return None;
    }
    let content = &after_delimiter[spaces..];
    Some(VisibleListLine {
        indent_len,
        indent_width: indent_width(&line[..indent_len]),
        marker_len: line.len() - content.len(),
        cap_base: line.len() - content.len(),
        number: rest[..digits].parse().ok().map(|number| (number, digits)),
        content: content.to_owned(),
    })
}

/// 太字・インラインコード・リンクの記号を除き、表示文字だけを残します。
/// 画像・自動リンク・エスケープされた記号は生テキストのままにし、
/// コードと裸URLの中身は記号として解釈しません。
fn visible_inline_markdown(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut rest = text;
    while !rest.is_empty() {
        let character = rest.chars().next().unwrap();
        // エスケープされた記号は、そのまま表示され、記法として働きません。
        if character == '\\'
            && rest[1..]
                .chars()
                .next()
                .is_some_and(|next| next.is_ascii_punctuation())
        {
            let escaped = rest[1..].chars().next().unwrap();
            result.push('\\');
            result.push(escaped);
            rest = &rest[1 + escaped.len_utf8()..];
            continue;
        }
        // 画像 ![文字](URL) は生テキストのまま表示されます。
        if rest.starts_with("![")
            && let Some(whole_len) = link_like_len(&rest[1..])
        {
            result.push_str(&rest[..1 + whole_len]);
            rest = &rest[1 + whole_len..];
            continue;
        }
        // 自動リンク <https://...> も生テキストのままです。
        if character == '<'
            && let Some(end) = rest.find('>')
            && rest[1..end].contains("://")
        {
            result.push_str(&rest[..=end]);
            rest = &rest[end + 1..];
            continue;
        }
        // リンク [文字](URL) は表示文字だけを残します。
        // 文字の中に別のリンクがある場合は内側だけがリンクになります。
        if character == '['
            && let Some((text_len, whole_len)) = link_parts(rest)
        {
            result.push_str(&visible_inline_markdown(&rest[1..1 + text_len]));
            rest = &rest[whole_len..];
            continue;
        }
        // 裸URLの中の記号は記法として解釈されません。
        if let Some(url_len) = bare_url_len(rest) {
            result.push_str(&rest[..url_len]);
            rest = &rest[url_len..];
            continue;
        }
        // 太字 **文字** は中身だけを残します（__ は生テキストのまま）。
        // 空白だけの中身は太字になりません。
        if rest.starts_with("**")
            && let Some(close) = rest[2..].find("**")
            && close > 0
            && !rest[2..2 + close].trim().is_empty()
        {
            result.push_str(&visible_inline_markdown(&rest[2..2 + close]));
            rest = &rest[2 + close + 2..];
            continue;
        }
        // インラインコードは中身だけを残し、中の記号は解釈しません。
        if character == '`' {
            let ticks = rest.chars().take_while(|c| *c == '`').count();
            let fence = "`".repeat(ticks);
            if let Some(close) = rest[ticks..].find(&fence)
                && close > 0
            {
                result.push_str(&rest[ticks..ticks + close]);
                rest = &rest[ticks + close + ticks..];
                continue;
            }
            // 閉じのないバッククォートの連続は、そのまま表示されます。
            result.push_str(&fence);
            rest = &rest[ticks..];
            continue;
        }
        result.push(character);
        rest = &rest[character.len_utf8()..];
    }
    result
}

/// [文字](URL) 形式なら、文字部分の長さと全体の長さを返します。
/// URLが空のもの、文字の中に [ があるものはリンクになりません。
fn link_parts(text: &str) -> Option<(usize, usize)> {
    let after_open = text.strip_prefix('[')?;
    let mut depth = 1usize;
    let mut text_len = None;
    for (index, character) in after_open.char_indices() {
        match character {
            '\\' => {}
            '[' => return None,
            ']' => {
                depth -= 1;
                if depth == 0 {
                    text_len = Some(index);
                    break;
                }
            }
            _ => {}
        }
    }
    let text_len = text_len?;
    let after_text = &after_open[text_len + 1..];
    let destination = after_text.strip_prefix('(')?;
    let destination_len = link_destination_len(destination)?;
    Some((text_len, 1 + text_len + 1 + 1 + destination_len))
}

/// [文字](URL) 形式全体の長さを返します（画像の判定に使います）。
fn link_like_len(text: &str) -> Option<usize> {
    link_parts(text).map(|(_, whole_len)| whole_len)
}

/// リンク先 (URL) の中身と閉じ括弧までの長さを返します。
/// <URL> 形式、括弧を含むURL、題名付きを受け付けます。
fn link_destination_len(text: &str) -> Option<usize> {
    let trimmed = text.trim_start();
    let leading = text.len() - trimmed.len();
    if let Some(after_open) = trimmed.strip_prefix('<') {
        let close = after_open.find('>')?;
        if close == 0 {
            return None;
        }
        let after_close = &after_open[close + 1..];
        let after_title = skip_link_title(after_close)?;
        return after_title
            .strip_prefix(')')
            .map(|_| text.len() - after_title.len() + 1);
    }
    // 括弧の釣り合いを取りながらURLの終わりを探します。
    let mut depth = 0usize;
    let mut end = None;
    for (index, character) in trimmed.char_indices() {
        match character {
            '(' => depth += 1,
            ')' if depth == 0 => {
                end = Some(index);
                break;
            }
            ')' => depth -= 1,
            ' ' | '\t' if depth == 0 => {
                end = Some(index);
                break;
            }
            _ => {}
        }
    }
    let end = end?;
    if end == 0 {
        return None;
    }
    let after_url = &trimmed[end..];
    if after_url.starts_with(')') {
        return Some(leading + end + 1);
    }
    let after_title = skip_link_title(after_url)?;
    after_title
        .strip_prefix(')')
        .map(|_| text.len() - after_title.len() + 1)
}

/// リンク先の題名（"題" など）を読み飛ばし、残りを返します。
fn skip_link_title(text: &str) -> Option<&str> {
    let trimmed = text.trim_start();
    if trimmed.starts_with(')') {
        return Some(trimmed);
    }
    let quote = trimmed.chars().next().filter(|c| matches!(c, '"' | '\''))?;
    let after_open = &trimmed[quote.len_utf8()..];
    let close = after_open.find(quote)?;
    Some(after_open[close + quote.len_utf8()..].trim_start())
}

/// 裸URL（http://、https://、www. で始まるもの）の長さを返します。
fn bare_url_len(text: &str) -> Option<usize> {
    if !(text.starts_with("http://") || text.starts_with("https://") || text.starts_with("www.")) {
        return None;
    }
    let end = text
        .char_indices()
        .find(|(_, character)| {
            character.is_whitespace()
                || matches!(
                    character,
                    '<' | '。' | '、' | '！' | '？' | '）' | '」' | '』' | '】'
                )
        })
        .map(|(index, _)| index)
        .unwrap_or(text.len());
    Some(end)
}
