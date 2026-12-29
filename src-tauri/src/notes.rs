use serde::Serialize;
use std::borrow::Cow;
use std::fs::{self, OpenOptions};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSummary {
    filename: String,
    updated_at: u64,
}

/// スニペットの1区間です。一致部分かどうかをフロント側で色分けします。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnippetSegment {
    text: String,
    is_match: bool,
}

/// 全文検索の1件です。タイトル一致のときはスニペットを持ちません。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteSearchResult {
    filename: String,
    updated_at: u64,
    snippet: Option<Vec<SnippetSegment>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDocument {
    filename: String,
    content: String,
}

/// アプリデータ領域からビルド種別に応じたメモ保存先を作成して返します。
fn notes_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let directory_name = if cfg!(debug_assertions) {
        "notes-dev"
    } else {
        "notes"
    };
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("アプリの保存先を取得できませんでした: {error}"))?
        .join(directory_name);

    fs::create_dir_all(&directory)
        .map_err(|error| format!("メモの保存先を作成できませんでした: {error}"))?;
    Ok(directory)
}

/// メモとして扱う拡張子（.txt / .md）かどうかを返します。
fn is_note_filename(filename: &str) -> bool {
    let lower = filename.to_ascii_lowercase();
    lower.ends_with(".txt") || lower.ends_with(".md")
}

/// 保存先の拡張子を検証します。フロントからは "txt" か "md" が渡ります。
fn validate_extension(extension: &str) -> Result<&str, String> {
    match extension {
        "txt" | "md" => Ok(extension),
        _ => Err("メモの拡張子が不正です。".to_owned()),
    }
}

/// Windowsの予約語ステム（CON等）かどうかを返します。
fn is_reserved_stem(stem: &str) -> bool {
    let lower = stem.to_ascii_lowercase();
    matches!(lower.as_str(), "con" | "nul" | "prn" | "aux")
        || (lower.len() == 4
            && (lower.starts_with("com") || lower.starts_with("lpt"))
            && lower.as_bytes()[3].is_ascii_digit()
            && lower.as_bytes()[3] != b'0')
}

/// メモ保存先の外へ出ないファイル名か検証します。
/// フロントからは一覧にある名前しか来ませんが、コマンド境界として
/// Windowsで使えない文字（: は代替データストリーム記法になります）や
/// 空ステム・予約語も弾きます。
fn validate_filename(filename: &str) -> Result<(), String> {
    let stem = filename
        .rsplit_once('.')
        .map(|(stem, _)| stem)
        .unwrap_or_default();
    if filename.is_empty()
        || filename == "."
        || filename == ".."
        || filename.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || filename.chars().any(|character| character.is_control())
        || !is_note_filename(filename)
        || stem.trim().is_empty()
        || is_reserved_stem(stem)
    {
        return Err("メモのファイル名が不正です。".to_owned());
    }

    Ok(())
}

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
fn markdown_plain_text(first_line: &str) -> String {
    // タイトルも表示テキストと同じ判定で平文にします。別実装にすると
    // - [] やタブ区切り、画像、コード内の記号などで表示とずれるためです。
    markdown_visible_text(first_line).trim().to_owned()
}

/// 先頭行からファイル名のタイトルを決めます。
/// .mdのときだけMarkdown記号を除いた平文を使い、.txtは従来通りです。
fn title_for_first_line(first_line: &str, extension: &str) -> String {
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
fn is_numbered_copy(filename_stem: &str, title: &str) -> bool {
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

/// メモをアトミックに保存します。方式は設定保存と共通です。
fn write_note_atomically(directory: &Path, filename: &str, note: &str) -> Result<(), String> {
    crate::atomic_write::write_atomically(directory, filename, note, "メモを保存できませんでした")
}

/// 空きがあるファイル名を番号付きで選び、新しいメモを既存ファイルへ上書きせず保存します。
/// ナンバリングは拡張子ごとに独立します（同名の .txt があっても .md はそのまま使えます）。
fn save_new_note(
    directory: &Path,
    title: &str,
    note: &str,
    extension: &str,
) -> Result<String, String> {
    let mut number = 0_u64;

    loop {
        let filename = if number == 0 {
            format!("{title}.{extension}")
        } else {
            format!("{title} ({number}).{extension}")
        };
        let path = directory.join(&filename);
        // 先に空ファイルで名前を確保し、既存メモを上書きしないようにします。
        let file = match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                number = number
                    .checked_add(1)
                    .ok_or_else(|| "メモのファイル名を決められませんでした。".to_owned())?;
                continue;
            }
            Err(error) => return Err(format!("メモを保存できませんでした: {error}")),
        };

        drop(file);
        if let Err(error) = write_note_atomically(directory, &filename, note) {
            let _ = fs::remove_file(&path);
            return Err(error);
        }

        return Ok(filename);
    }
}

/// リネーム先のファイル名を、既存ファイルと衝突しない番号付きで選びます。
/// 拡張子は指定されたものを使い、変換時も衝突すればナンバリングします。
fn available_rename_filename(
    directory: &Path,
    title: &str,
    current_filename: &str,
    extension: &str,
) -> Result<String, String> {
    let mut number = 0_u64;

    loop {
        let filename = if number == 0 {
            format!("{title}.{extension}")
        } else {
            format!("{title} ({number}).{extension}")
        };

        // 大文字小文字だけが違う場合は同じファイルとして、現在の名前を保ちます。
        if filename.to_lowercase() == current_filename.to_lowercase() {
            return Ok(current_filename.to_owned());
        }
        if !directory.join(&filename).exists() {
            return Ok(filename);
        }

        number = number
            .checked_add(1)
            .ok_or_else(|| "メモのファイル名を決められませんでした。".to_owned())?;
    }
}

#[tauri::command]
/// メモを保存し、現在のファイル名を返します。
/// 拡張子が現在のファイルと違う場合は、保存時に変換します。
pub fn save_note(
    app: AppHandle,
    note: String,
    current_filename: Option<String>,
    extension: String,
) -> Result<String, String> {
    let directory = notes_directory(&app)?;
    save_note_in_directory(&directory, &note, current_filename.as_deref(), &extension)
}

/// 指定ディレクトリへメモを保存します（テスト用に切り出した本体です）。
fn save_note_in_directory(
    directory: &Path,
    note: &str,
    current_filename: Option<&str>,
    extension: &str,
) -> Result<String, String> {
    let extension = validate_extension(extension)?;
    if let Some(filename) = current_filename {
        validate_filename(filename)?;
    }

    let first_line = note.split('\n').next().unwrap_or_default();
    let title = match current_filename {
        Some(filename) => {
            let current_title = Path::new(filename)
                .file_stem()
                .and_then(|stem| stem.to_str())
                .unwrap_or("メモ");
            let content_title = title_for_first_line(first_line, extension);

            if first_line.trim().is_empty() || is_numbered_copy(current_title, &content_title) {
                current_title.to_owned()
            } else {
                content_title
            }
        }
        None => title_for_first_line(first_line, extension),
    };

    let Some(current_filename) = current_filename else {
        return save_new_note(directory, &title, note, extension);
    };

    let filename = available_rename_filename(directory, &title, current_filename, extension)?;
    let next_path = directory.join(&filename);
    let current_path = directory.join(current_filename);
    if current_filename != filename {
        match fs::rename(&current_path, &next_path) {
            Ok(()) => {}
            // 編集中にファイルが外部で削除・リネームされていた場合は、
            // 本文の行き場をなくさないよう新規保存として扱います。
            // 同名ファイルが既にあればナンバリングで避けます。
            Err(error) if error.kind() == ErrorKind::NotFound => {
                return save_new_note(directory, &title, note, extension);
            }
            Err(error) => {
                return Err(format!("メモの名前を変更できませんでした: {error}"));
            }
        }
        if let Err(error) = write_note_atomically(directory, &filename, note) {
            // 書き込みに失敗しても元の内容は残っているので、名前だけ戻します。
            let _ = fs::rename(&next_path, &current_path);
            return Err(error);
        }
    } else {
        write_note_atomically(directory, &filename, note)?;
    }

    Ok(filename)
}

#[tauri::command]
/// 現在のメモを別のファイルとして保存し、保存したファイル名を返します。
pub fn save_note_as_new(
    app: AppHandle,
    note: String,
    current_filename: Option<String>,
    extension: String,
) -> Result<String, String> {
    let extension = validate_extension(&extension)?;
    if let Some(filename) = &current_filename {
        validate_filename(filename)?;
    }

    let directory = notes_directory(&app)?;
    save_note_as_new_in_directory(&directory, &note, current_filename.as_deref(), extension)
}

/// 指定ディレクトリへ新しいファイルとして保存します（テスト用に切り出した本体です）。
fn save_note_as_new_in_directory(
    directory: &Path,
    note: &str,
    current_filename: Option<&str>,
    extension: &str,
) -> Result<String, String> {
    let first_line = note.split('\n').next().unwrap_or_default();
    let title = match current_filename {
        Some(filename) if first_line.trim().is_empty() => Path::new(filename)
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or("メモ")
            .to_owned(),
        _ => title_for_first_line(first_line, extension),
    };
    save_new_note(directory, &title, note, extension)
}

#[tauri::command]
/// 更新日時の新しい順でメモの一覧を返します。
pub fn list_notes(app: AppHandle) -> Result<Vec<NoteSummary>, String> {
    let directory = notes_directory(&app)?;
    let entries = fs::read_dir(&directory)
        .map_err(|error| format!("メモ一覧を読み込めませんでした: {error}"))?;
    let mut notes = Vec::new();

    for entry in entries {
        let entry = entry.map_err(|error| format!("メモ一覧を読み込めませんでした: {error}"))?;
        if !entry
            .file_type()
            .map_err(|error| format!("メモの情報を読み込めませんでした: {error}"))?
            .is_file()
        {
            continue;
        }

        let filename = entry.file_name().to_string_lossy().into_owned();
        if !is_note_filename(&filename) {
            continue;
        }

        let updated_at = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis().min(u64::MAX as u128) as u64)
            .unwrap_or_default();
        notes.push(NoteSummary {
            filename,
            updated_at,
        });
    }

    notes.sort_by_key(|note| std::cmp::Reverse(note.updated_at));
    Ok(notes)
}

/// リスト項目の文脈です。続き行と入れ子の判定に使います。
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
fn markdown_visible_text(content: &str) -> String {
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
        let heading_indent = line.chars().take_while(|c| *c == ' ').count();
        if heading_indent >= 4
            && !parent_stack.is_empty()
            && let Some(visible) = strip_heading_marker(&line[heading_indent..])
        {
            visible_lines.push(format!(
                "{}{}",
                &line[..heading_indent],
                visible_inline_markdown(&visible)
            ));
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

/// 続き行の位置に合うリスト文脈を探します（本文開始位置か、そこから4単位で深い位置）。
fn find_continuation_context(stack: &[ListContext], indent: usize) -> Option<usize> {
    stack.iter().rposition(|context| {
        indent >= context.marker_len && (indent - context.marker_len).is_multiple_of(4)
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
fn search_notes_in_directory(
    directory: &Path,
    query: &str,
) -> Result<Vec<NoteSearchResult>, String> {
    let terms = search_terms(query);
    if terms.is_empty() {
        return Ok(Vec::new());
    }
    let entries = fs::read_dir(directory)
        .map_err(|error| format!("メモ一覧を読み込めませんでした: {error}"))?;
    let mut results = Vec::new();

    for entry in entries {
        let entry = entry.map_err(|error| format!("メモ一覧を読み込めませんでした: {error}"))?;
        if !entry
            .file_type()
            .map_err(|error| format!("メモの情報を読み込めませんでした: {error}"))?
            .is_file()
        {
            continue;
        }
        let filename = entry.file_name().to_string_lossy().into_owned();
        if !is_note_filename(&filename) {
            continue;
        }
        let title = LoweredText::new(&filename);
        // 全ての検索語がタイトルに一致する場合は、スニペットも付かないため
        // 本文を読む必要がありません。
        let all_terms_in_title = terms.iter().all(|term| title.contains(term));
        let snippet = if all_terms_in_title {
            None
        } else {
            // 読めないメモは検索対象から外し、他のメモの検索は続けます。
            let Ok(content) = fs::read_to_string(entry.path()) else {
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

        let updated_at = entry
            .metadata()
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis().min(u64::MAX as u128) as u64)
            .unwrap_or_default();
        results.push(NoteSearchResult {
            filename,
            updated_at,
            snippet,
        });
    }

    results.sort_by_key(|note| std::cmp::Reverse(note.updated_at));
    Ok(results)
}

#[tauri::command]
/// タイトルと本文を部分一致検索し、一致したメモを返します。
/// 全ファイルの読み込みでメインスレッドを塞がないよう、別スレッドで実行します。
pub async fn search_notes(app: AppHandle, query: String) -> Result<Vec<NoteSearchResult>, String> {
    let directory = notes_directory(&app)?;
    tauri::async_runtime::spawn_blocking(move || search_notes_in_directory(&directory, &query))
        .await
        .map_err(|error| format!("メモを検索できませんでした: {error}"))?
}

#[tauri::command]
/// 指定したファイル名のメモを読み込みます。
pub fn open_note(app: AppHandle, filename: String) -> Result<NoteDocument, String> {
    validate_filename(&filename)?;
    let path = notes_directory(&app)?.join(&filename);
    let content =
        fs::read_to_string(path).map_err(|error| format!("メモを読み込めませんでした: {error}"))?;
    Ok(NoteDocument { filename, content })
}

#[tauri::command]
/// 指定したファイル名のメモを削除します。
pub fn delete_note(app: AppHandle, filename: String) -> Result<(), String> {
    validate_filename(&filename)?;
    let path = notes_directory(&app)?.join(filename);
    fs::remove_file(path).map_err(|error| format!("メモを削除できませんでした: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_directory(name: &str) -> PathBuf {
        // 同じ名前のテストが並列実行されても衝突しないよう、呼び出しごとに
        // 連番を付けて一意なディレクトリにします。
        static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let sequence = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let directory = std::env::temp_dir().join(format!(
            "mayo-notes-test-{}-{name}-{sequence}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&directory);
        fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[test]
    fn atomic_write_replaces_content_without_leaving_temporary_file() {
        let directory = test_directory("atomic-replace");
        fs::write(directory.join("買い物.txt"), "古い内容").unwrap();

        write_note_atomically(&directory, "買い物.txt", "新しい内容").unwrap();

        assert_eq!(
            fs::read_to_string(directory.join("買い物.txt")).unwrap(),
            "新しい内容"
        );
        let remaining: Vec<_> = fs::read_dir(&directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(remaining.len(), 1);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn atomic_write_failure_keeps_existing_file_and_cleans_up() {
        let directory = test_directory("atomic-failure");
        // 置き換え先をフォルダにして、renameを失敗させます。
        fs::create_dir(directory.join("買い物.txt")).unwrap();

        let result = write_note_atomically(&directory, "買い物.txt", "新しい内容");

        assert!(result.is_err());
        assert!(directory.join("買い物.txt").is_dir());
        let remaining: Vec<_> = fs::read_dir(&directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(remaining.len(), 1);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn save_new_note_uses_numbered_name_and_writes_content() {
        let directory = test_directory("save-new");
        fs::write(directory.join("買い物.txt"), "既存").unwrap();

        let filename = save_new_note(&directory, "買い物", "本文", "txt").unwrap();

        assert_eq!(filename, "買い物 (1).txt");
        assert_eq!(
            fs::read_to_string(directory.join(&filename)).unwrap(),
            "本文"
        );
        assert_eq!(
            fs::read_to_string(directory.join("買い物.txt")).unwrap(),
            "既存"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn rename_filename_uses_title_when_free() {
        let directory = test_directory("free");

        let filename = available_rename_filename(&directory, "買い物", "旅行.txt", "txt").unwrap();

        assert_eq!(filename, "買い物.txt");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn rename_filename_uses_number_when_title_is_taken() {
        let directory = test_directory("taken");
        fs::write(directory.join("買い物.txt"), "").unwrap();
        fs::write(directory.join("買い物 (1).txt"), "").unwrap();

        let filename = available_rename_filename(&directory, "買い物", "旅行.txt", "txt").unwrap();

        assert_eq!(filename, "買い物 (2).txt");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn rename_filename_keeps_current_name_when_unchanged() {
        let directory = test_directory("unchanged");
        fs::write(directory.join("買い物 (1).txt"), "").unwrap();

        let filename =
            available_rename_filename(&directory, "買い物 (1)", "買い物 (1).txt", "txt").unwrap();

        assert_eq!(filename, "買い物 (1).txt");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn rename_filename_keeps_current_name_for_case_only_change() {
        let directory = test_directory("case-only");
        fs::write(directory.join("Foo.txt"), "").unwrap();

        let filename = available_rename_filename(&directory, "foo", "Foo.txt", "txt").unwrap();

        assert_eq!(filename, "Foo.txt");
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn search_matches_title_and_body_with_and_terms() {
        let directory = test_directory("search-and");
        fs::write(directory.join("買い物.txt"), "牛乳を2本買う\n卵も買う").unwrap();
        fs::write(directory.join("日記.txt"), "牛乳を飲んだ").unwrap();

        // 半角・全角スペースどちらの区切りでもAND検索になります。
        let results = search_notes_in_directory(&directory, "買い物　卵").unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].filename, "買い物.txt");
        // タイトルに一致する語があるため、スニペットは付きません。
        assert!(results[0].snippet.is_none());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn search_title_only_match_does_not_read_body() {
        let directory = test_directory("search-title-only");
        // 本文がUTF-8として読めなくても、全ての検索語がタイトルに一致すれば
        // 本文を読まずに結果へ含めます。
        fs::write(directory.join("買い物.txt"), [0xff, 0xfe]).unwrap();

        let results = search_notes_in_directory(&directory, "買い物").unwrap();
        assert_eq!(results.len(), 1);
        assert!(results[0].snippet.is_none());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn search_is_case_insensitive_in_title_and_body() {
        let directory = test_directory("search-case");
        fs::write(directory.join("memo.txt"), "Hello Mayo").unwrap();

        let results = search_notes_in_directory(&directory, "HELLO").unwrap();
        assert_eq!(results.len(), 1);
        let snippet = results[0].snippet.as_ref().unwrap();
        let highlighted: Vec<&str> = snippet
            .iter()
            .filter(|segment| segment.is_match)
            .map(|segment| segment.text.as_str())
            .collect();
        assert_eq!(highlighted, vec!["Hello"]);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn search_snippet_highlights_first_matching_line() {
        let directory = test_directory("search-snippet");
        fs::write(
            directory.join("メモ.txt"),
            "関係ない行\n今日は牛乳を2本買う予定\n牛乳は明日",
        )
        .unwrap();

        let results = search_notes_in_directory(&directory, "牛乳").unwrap();
        assert_eq!(results.len(), 1);
        let snippet = results[0].snippet.as_ref().unwrap();
        let text: String = snippet
            .iter()
            .map(|segment| segment.text.as_str())
            .collect();
        assert_eq!(text, "今日は牛乳を2本買う予定");
        let highlighted: Vec<&str> = snippet
            .iter()
            .filter(|segment| segment.is_match)
            .map(|segment| segment.text.as_str())
            .collect();
        assert_eq!(highlighted, vec!["牛乳"]);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn search_snippet_cuts_long_lines_around_match() {
        let directory = test_directory("search-cut");
        let line = format!("{}牛乳{}", "あ".repeat(50), "い".repeat(50));
        fs::write(directory.join("長いメモ.txt"), line).unwrap();

        let results = search_notes_in_directory(&directory, "牛乳").unwrap();
        let snippet = results[0].snippet.as_ref().unwrap();
        let text: String = snippet
            .iter()
            .map(|segment| segment.text.as_str())
            .collect();
        assert_eq!(
            text,
            format!("…{}牛乳{}…", "あ".repeat(15), "い".repeat(15))
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn save_new_note_numbers_per_extension() {
        let directory = test_directory("save-new-md");
        fs::write(directory.join("買い物.txt"), "既存").unwrap();

        // 同名の .txt があっても .md は番号なしで使えます。
        let filename = save_new_note(&directory, "買い物", "本文", "md").unwrap();
        assert_eq!(filename, "買い物.md");

        // .md 同士が衝突したらナンバリングします。
        let filename = save_new_note(&directory, "買い物", "本文2", "md").unwrap();
        assert_eq!(filename, "買い物 (1).md");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn save_note_converts_extension_and_keeps_content() {
        let directory = test_directory("convert-ext");
        fs::write(directory.join("買い物.txt"), "買い物\n牛乳").unwrap();

        let filename =
            save_note_in_directory(&directory, "買い物\n牛乳と卵", Some("買い物.txt"), "md")
                .unwrap();

        assert_eq!(filename, "買い物.md");
        assert!(!directory.join("買い物.txt").exists());
        assert_eq!(
            fs::read_to_string(directory.join("買い物.md")).unwrap(),
            "買い物\n牛乳と卵"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn save_note_conversion_numbers_when_target_exists() {
        let directory = test_directory("convert-ext-taken");
        fs::write(directory.join("買い物.txt"), "買い物\n牛乳").unwrap();
        fs::write(directory.join("買い物.md"), "別のメモ").unwrap();

        let filename =
            save_note_in_directory(&directory, "買い物\n牛乳", Some("買い物.txt"), "md").unwrap();

        assert_eq!(filename, "買い物 (1).md");
        assert_eq!(
            fs::read_to_string(directory.join("買い物.md")).unwrap(),
            "別のメモ"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn save_note_keeps_md_extension_on_rename() {
        let directory = test_directory("rename-md");
        fs::write(directory.join("買い物.md"), "買い物\n牛乳").unwrap();

        let filename =
            save_note_in_directory(&directory, "旅行\n切符", Some("買い物.md"), "md").unwrap();

        assert_eq!(filename, "旅行.md");
        assert!(!directory.join("買い物.md").exists());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn search_includes_md_notes() {
        let directory = test_directory("search-md");
        fs::write(directory.join("買い物.md"), "# 買い物\n牛乳を買う").unwrap();
        fs::write(directory.join("日記.txt"), "牛乳は飲んだ").unwrap();
        fs::write(directory.join("無関係.csv"), "牛乳").unwrap();

        let results = search_notes_in_directory(&directory, "牛乳").unwrap();
        let mut filenames: Vec<&str> = results.iter().map(|r| r.filename.as_str()).collect();
        filenames.sort();
        assert_eq!(filenames, vec!["日記.txt", "買い物.md"]);
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn validate_filename_accepts_md_and_rejects_others() {
        assert!(validate_filename("メモ.md").is_ok());
        assert!(validate_filename("メモ.MD").is_ok());
        assert!(validate_filename("メモ.txt").is_ok());
        assert!(validate_filename("メモ.csv").is_err());
        assert!(validate_filename("../メモ.md").is_err());
        // Windowsで使えない文字・空ステム・予約語は弾きます。
        assert!(validate_filename("メモ:stream.txt").is_err());
        assert!(validate_filename("メモ\u{0007}.txt").is_err());
        assert!(validate_filename(".txt").is_err());
        assert!(validate_filename(" .txt").is_err());
        assert!(validate_filename("CON.txt").is_err());
        assert!(validate_filename("com1.md").is_err());
        assert!(validate_filename("console.txt").is_ok());
        assert!(validate_extension("md").is_ok());
        assert!(validate_extension("exe").is_err());
    }

    #[test]
    fn save_note_falls_back_to_new_when_current_file_is_gone() {
        // 編集中に外部で削除された状態から、タイトル変更を伴う保存をします。
        let directory = test_directory("save-missing-current");
        let filename =
            save_note_in_directory(&directory, "新しい題\n本文", Some("旅行.txt"), "txt")
                .unwrap();
        assert_eq!(filename, "新しい題.txt");
        assert_eq!(
            fs::read_to_string(directory.join(&filename)).unwrap(),
            "新しい題\n本文"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn save_note_fallback_numbers_when_title_is_taken() {
        // 外部削除後に同名ファイルがある場合は上書きせず番号を付けます。
        let directory = test_directory("save-missing-taken");
        fs::write(directory.join("新しい題.txt"), "既存").unwrap();
        let filename =
            save_note_in_directory(&directory, "新しい題\n本文", Some("旅行.txt"), "txt")
                .unwrap();
        assert_eq!(filename, "新しい題 (1).txt");
        assert_eq!(
            fs::read_to_string(directory.join("新しい題.txt")).unwrap(),
            "既存"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn markdown_title_uses_plain_text() {
        // 見出し・チェックボックス・太字・コード・リンクの記号を除きます。
        assert_eq!(markdown_plain_text("# タイトル"), "タイトル");
        assert_eq!(
            markdown_plain_text("### **太字**な見出し ##"),
            "太字な見出し"
        );
        assert_eq!(markdown_plain_text("- [ ] 買い物"), "買い物");
        assert_eq!(markdown_plain_text("1. 手順"), "手順");
        assert_eq!(
            markdown_plain_text("**太字**と`code`と[文字](https://example.com)"),
            "太字とcodeと文字"
        );
        // 引用と親のない深い字下げは対象記法外のため、そのまま残します。
        assert_eq!(markdown_plain_text("> - [] 買い物"), "> - [] 買い物");
        assert_eq!(markdown_plain_text("    - 買い物"), "- 買い物");
        // 成立していない記号はそのまま残します。
        assert_eq!(markdown_plain_text("#タイトル"), "#タイトル");
        assert_eq!(markdown_plain_text("-項目"), "-項目");
        assert_eq!(markdown_plain_text("**閉じていない"), "**閉じていない");
        // 区切り線・10桁以上の番号・フェンス開始行もそのまま残します。
        assert_eq!(markdown_plain_text("- - -"), "- - -");
        assert_eq!(markdown_plain_text("1234567890. 項目"), "1234567890. 項目");
        assert_eq!(markdown_plain_text("123456789. 項目"), "項目");
        assert_eq!(markdown_plain_text("```"), "```");
        // 表示と揃えるケースです。* / + は対象記法外、- [] とタブ区切りは
        // チェックボックス・リストとして除き、画像とコード内はそのままです。
        assert_eq!(markdown_plain_text("* 買い物"), "* 買い物");
        assert_eq!(markdown_plain_text("+ 買い物"), "+ 買い物");
        assert_eq!(markdown_plain_text("- [] 買い物"), "買い物");
        assert_eq!(markdown_plain_text("-\t買い物"), "買い物");
        assert_eq!(markdown_plain_text("1.\t手順"), "手順");
        assert_eq!(markdown_plain_text("![画像](url)"), "![画像](url)");
        assert_eq!(markdown_plain_text("`**太字**`"), "**太字**");
        assert_eq!(markdown_plain_text("- # 見出し"), "見出し");
        assert_eq!(markdown_plain_text("# C#"), "C#");
    }

    #[test]
    fn save_md_note_names_file_from_plain_title() {
        let directory = test_directory("md-plain-title");

        // 新規保存では見出し記号を除いた名前になります。
        let filename = save_note_in_directory(&directory, "# タイトル\n本文", None, "md").unwrap();
        assert_eq!(filename, "タイトル.md");

        // .txtでは従来通り記号を含んだ名前のままです。
        let filename = save_note_in_directory(&directory, "# タイトル\n本文", None, "txt").unwrap();
        assert_eq!(filename, "# タイトル.txt");

        // 拡張子切替の保存でも平文の名前へ寄ります。
        fs::write(directory.join("# 旅行.txt"), "# 旅行\n切符").unwrap();
        let filename =
            save_note_in_directory(&directory, "# 旅行\n切符", Some("# 旅行.txt"), "md").unwrap();
        assert_eq!(filename, "旅行.md");

        // 新規保存（save as new）でも同じです。
        let filename =
            save_note_as_new_in_directory(&directory, "- [ ] 買い物\n牛乳", None, "md").unwrap();
        assert_eq!(filename, "買い物.md");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn search_md_ignores_hidden_markers() {
        let directory = test_directory("search-md-hidden");
        fs::write(
            directory.join("買い物.md"),
            "# 買い物\n- 牛乳\n- [ ] 卵\n1. 手順1\n**太字**と[文字](https://example.com)",
        )
        .unwrap();
        fs::write(directory.join("日記.txt"), "# 日記").unwrap();

        // 隠れた記号だけの一致は.mdではヒットしません（.txtは従来通り）。
        let results = search_notes_in_directory(&directory, "#").unwrap();
        let filenames: Vec<&str> = results.iter().map(|r| r.filename.as_str()).collect();
        assert_eq!(filenames, vec!["日記.txt"]);
        assert!(
            search_notes_in_directory(&directory, "**")
                .unwrap()
                .is_empty()
        );
        assert!(
            search_notes_in_directory(&directory, "example.com")
                .unwrap()
                .is_empty()
        );
        // 番号リストの番号も構造として対象外で、本文中の数字だけがヒットします。
        let results = search_notes_in_directory(&directory, "1").unwrap();
        assert_eq!(results.len(), 1);
        let snippet = results[0].snippet.as_ref().unwrap();
        let text: String = snippet
            .iter()
            .map(|segment| segment.text.as_str())
            .collect();
        assert_eq!(text, "手順1");
        // 表示されている文字は従来通りヒットし、スニペットも表示文字だけになります。
        let results = search_notes_in_directory(&directory, "太字").unwrap();
        assert_eq!(results.len(), 1);
        let snippet = results[0].snippet.as_ref().unwrap();
        let text: String = snippet
            .iter()
            .map(|segment| segment.text.as_str())
            .collect();
        assert_eq!(text, "太字と文字");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn markdown_visible_text_keeps_unsupported_list_forms_raw() {
        // 引用内リストは生テキストのままです。
        assert_eq!(markdown_visible_text("> - [] 項目"), "> - [] 項目");
        assert_eq!(markdown_visible_text("> - 項目"), "> - 項目");
        assert_eq!(markdown_visible_text("> 1. 項目"), "> 1. 項目");
        // 親のない深い字下げはコードブロックとして生テキストのままです。
        assert_eq!(markdown_visible_text("    - 項目"), "    - 項目");
        assert_eq!(markdown_visible_text("\t- 項目"), "\t- 項目");
        // 段落直後の番号リストは、1から始まる場合だけ記号を除きます。
        assert_eq!(
            markdown_visible_text("文章\n2. 項目\n3. 次"),
            "文章\n2. 項目\n3. 次"
        );
        assert_eq!(markdown_visible_text("文章\n1. 項目"), "文章\n項目");
        // 親文脈のある入れ子は、空行を挟んでも従来通りです。
        assert_eq!(markdown_visible_text("- 親\n    - 子"), "親\n子");
        assert_eq!(markdown_visible_text("- 親\n\n    - 子"), "親\n\n子");
        // フェンス／HTMLブロック内のリストは生テキストのままです。
        assert_eq!(
            markdown_visible_text("```\n1. a\n3. b\n```"),
            "```\n1. a\n3. b\n```"
        );
        assert_eq!(
            markdown_visible_text("<div>\n- 項目\n</div>"),
            "<div>\n- 項目\n</div>"
        );
        // 段を飛ばした字下げ・箇条書き直後の番号・10桁・区切り線も生テキストです。
        assert_eq!(
            markdown_visible_text("- 親\n        - 子"),
            "親\n        - 子"
        );
        assert_eq!(markdown_visible_text("- 項目\n2. 次"), "項目\n2. 次");
        assert_eq!(
            markdown_visible_text("- 親\n通常行\n    - 子"),
            "親\n通常行\n子"
        );
        assert_eq!(
            markdown_visible_text("1234567890. 項目"),
            "1234567890. 項目"
        );
        assert_eq!(markdown_visible_text("- - -"), "- - -");
    }

    #[test]
    fn search_is_case_insensitive_and_empty_query_matches_nothing() {
        let directory = test_directory("search-case");
        fs::write(directory.join("memo.txt"), "Hello World").unwrap();

        assert_eq!(
            search_notes_in_directory(&directory, "hello")
                .unwrap()
                .len(),
            1
        );
        assert!(
            search_notes_in_directory(&directory, "  ")
                .unwrap()
                .is_empty()
        );
        assert!(
            search_notes_in_directory(&directory, "不在")
                .unwrap()
                .is_empty()
        );
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn search_does_not_match_part_of_a_lowercase_expansion() {
        // İ（U+0130）は小文字化すると i＋結合ドットになります。
        // その一部だけの検索語では当たらず、İ 自体では当たります。
        // メモ内検索（正規表現の iu）と同じ扱いに揃えるための確認です。
        let directory = test_directory("search-lowercase-expansion");
        fs::write(directory.join("memo.txt"), "aİb").unwrap();

        for query in ["i", "\u{307}", "ai", "ib"] {
            assert!(
                search_notes_in_directory(&directory, query)
                    .unwrap()
                    .is_empty(),
                "query {query:?} should not match"
            );
        }
        let results = search_notes_in_directory(&directory, "İ").unwrap();
        assert_eq!(results.len(), 1);
        let snippet = results[0].snippet.as_ref().unwrap();
        let highlighted: Vec<&str> = snippet
            .iter()
            .filter(|segment| segment.is_match)
            .map(|segment| segment.text.as_str())
            .collect();
        assert_eq!(highlighted, vec!["İ"]);
        // 境界に揃わない一致の後ろにある通常の一致は拾います。
        fs::write(directory.join("memo.txt"), "İ i").unwrap();
        assert_eq!(search_notes_in_directory(&directory, "i").unwrap().len(), 1);
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn markdown_visible_text_matches_shared_fixtures() {
        // メモ内検索（TS側）と共有する契約フィクスチャです。
        // 同じファイルを src/components/markdownElements.test.ts でも読みます。
        let fixtures: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../fixtures/markdown-visible-text.json"))
                .unwrap();
        let mut mismatches = Vec::new();
        for fixture in fixtures {
            let input = fixture["input"].as_str().unwrap();
            let visible = fixture["visible"].as_str().unwrap();
            let actual = markdown_visible_text(input);
            if actual != visible {
                mismatches.push(format!(
                    "input: {input:?} expected: {visible:?} actual: {actual:?}"
                ));
            }
        }
        assert!(mismatches.is_empty(), "{}", mismatches.join("\n"));
    }
}
