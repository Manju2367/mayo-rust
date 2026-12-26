import { EditorSelection, Prec, type EditorState, type Extension } from "@codemirror/state";
import { ensureSyntaxTree, indentUnit } from "@codemirror/language";
import { EditorView, ViewPlugin, keymap, type Command } from "@codemirror/view";
import { indentLess, indentMore } from "@codemirror/commands";
import { openUrl } from "@tauri-apps/plugin-opener";

/**
 * .mdメモの入力補助です。Ctrl+Bの太字トグル、リストの自動継続、
 * Shift+Enterの続き行、Backspaceでのリスト解除、Tab / Shift+Tabの
 * インデント、Ctrl+クリックでリンクを開く挙動をまとめます。
 * ライブ表示と一緒に有効化するため、.txtメモの挙動には影響しません。
 */

/** インデント1段分のスペース数です。 */
export const LIST_INDENT_SPACES = 4;

/** リスト行の行頭記号を分解したものです。 */
interface ListLine {
  /** 行頭のインデント（空白またはタブ）。 */
  indent: string;
  /** 記号の種類です。 */
  kind: "bullet" | "ordered" | "task";
  /** 番号リストの現在の番号です。 */
  number?: number;
  /** 番号の後ろの区切り文字（. か )）です。 */
  delimiter?: string;
  /** 行頭記号と後続の空白までの長さです。 */
  markerLength: number;
  /** 記号の後ろの本文です。 */
  content: string;
}

// チェックボックスは - [ ] / - [x] のほか、中に空白のない - [] も受け付けます。
const listLinePattern = /^([ \t]*)(?:(-)([ \t]+)(\[(?: |x|X)?\][ \t]+)?|(\d+)([.)])([ \t]+))(.*)$/;

/** 行テキストがリスト項目なら分解し、そうでなければnullを返します。 */
export function parseListLine(text: string): ListLine | null {
  const match = listLinePattern.exec(text);
  if (!match) return null;
  const [, indent, bullet, bulletSpace, task, number, delimiter, orderedSpace, content] = match;
  if (bullet) {
    return {
      indent,
      kind: task ? "task" : "bullet",
      markerLength: indent.length + bullet.length + bulletSpace.length + (task?.length ?? 0),
      content,
    };
  }
  return {
    indent,
    kind: "ordered",
    number: Number(number),
    delimiter,
    markerLength: indent.length + number.length + delimiter.length + orderedSpace.length,
    content,
  };
}

/** 次のリスト項目の行頭記号（インデント込み）を作ります。 */
function nextListMarker(list: ListLine): string {
  if (list.kind === "task") return `${list.indent}- [ ] `;
  if (list.kind === "ordered") return `${list.indent}${(list.number ?? 1) + 1}${list.delimiter} `;
  return `${list.indent}- `;
}

/**
 * 続き行の親リスト項目を探します。
 * 続き行かどうかは、上の行をたどって本文開始位置が一致する
 * リスト項目があるかで判定します。入れ子の項目を挟んで
 * 親項目の続き行になる場合があるため、一致しない項目は読み飛ばします。
 * 空行や字下げのない行を挟んだ場合は続き行ではありません。
 * 続き行のインデントはShift+Enterが入れる半角スペースだけを対象にします。
 * タブも数えると、例えば箇条書きの下でタブを2回打った行が
 * 本文開始位置（2文字）と一致して続き行と誤判定され、
 * 表示装飾でタブが隠れてカーソルが進まないように見えます。
 */
function findContinuationParent(
  state: EditorState,
  lineNumber: number,
): { indentLength: number; parent: ListLine } | null {
  const line = state.doc.line(lineNumber);
  if (parseListLine(line.text)) return null;
  const indentLength = /^ +/.exec(line.text)?.[0].length ?? 0;
  if (indentLength === 0) return null;
  for (let number = lineNumber - 1; number >= 1; number -= 1) {
    const above = state.doc.line(number);
    if (above.text.trim() === "") return null;
    const aboveList = parseListLine(above.text);
    if (aboveList) {
      if (aboveList.markerLength === indentLength) return { indentLength, parent: aboveList };
      continue;
    }
    const aboveIndentLength = /^ +/.exec(above.text)?.[0].length ?? 0;
    if (aboveIndentLength === 0) return null;
  }
  return null;
}

/**
 * Enterでリストを継続します。
 * Shift+Enterの続き行に文字がある状態でEnterした場合は、親項目と
 * 同じ種類・同じ段の次の項目を挿入します。空の続き行でEnterした場合は、
 * 続き行のインデントを消して普通の空行に戻します。
 * 空の項目でEnterした場合は、インデントがあれば1段戻し、
 * なければ記号を消してリストを終了します。
 * リスト行・続き行でない・選択範囲がある・カーソルが記号や
 * 続き行のインデントより前にある場合は、falseを返して通常の改行に任せます。
 */
export const continueList: Command = (view) => {
  const { state } = view;
  const range = state.selection.main;
  if (!range.empty) return false;
  const line = state.doc.lineAt(range.from);
  const list = parseListLine(line.text);
  if (!list) {
    const continuation = findContinuationParent(state, line.number);
    if (!continuation) return false;
    if (range.from < line.from + continuation.indentLength) return false;
    if (line.text.trim() === "") {
      // 空の続き行ではリスト項目にせず、インデントを消して空行に戻します。
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: "" },
        selection: { anchor: line.from },
        scrollIntoView: true,
      });
    } else {
      const marker = nextListMarker(continuation.parent);
      const insert = `\n${marker}`;
      view.dispatch({
        changes: { from: range.from, insert },
        selection: { anchor: range.from + insert.length },
        scrollIntoView: true,
      });
    }
    return true;
  }
  if (range.from < line.from + list.markerLength) return false;

  if (list.content.trim() === "") {
    // 空の項目です。インデントを1段戻すか、記号を消して終了します。
    if (list.indent.length > 0) {
      const dedent = list.indent.endsWith("\t")
        ? 1
        : Math.min(LIST_INDENT_SPACES, list.indent.length);
      view.dispatch({
        changes: { from: line.from, to: line.from + dedent },
        selection: { anchor: range.from - dedent },
        scrollIntoView: true,
      });
    } else {
      view.dispatch({
        changes: { from: line.from, to: line.from + list.markerLength },
        selection: { anchor: line.from },
        scrollIntoView: true,
      });
    }
    return true;
  }

  const insert = `\n${nextListMarker(list)}`;
  view.dispatch({
    changes: { from: range.from, insert },
    selection: { anchor: range.from + insert.length },
    scrollIntoView: true,
  });
  return true;
};

/**
 * 続き行の行頭に入れるスペースを返します。
 * リスト項目の行では本文開始位置（インデント＋記号幅）に合わせ、
 * 既に続き行にいる場合はそのインデントを引き継ぎます。
 * 続き行かどうかは、上の行をたどって本文開始位置が一致する
 * リスト項目があるかで判定します。対象でなければnullです。
 */
function continuationIndent(state: EditorState, lineNumber: number): string | null {
  const line = state.doc.line(lineNumber);
  const list = parseListLine(line.text);
  if (list) return " ".repeat(list.markerLength);

  const continuation = findContinuationParent(state, lineNumber);
  return continuation ? " ".repeat(continuation.indentLength) : null;
}

/**
 * Shift+Enterで改行します。リスト項目内では続き行として
 * 本文開始位置に揃えたスペースを入れ、それ以外では通常の改行です。
 */
export const insertListContinuation: Command = (view) => {
  const { state } = view;
  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  const list = parseListLine(line.text);
  const indent =
    range.empty && (!list || range.from >= line.from + list.markerLength)
      ? continuationIndent(state, line.number)
      : null;
  const insert = indent === null ? "\n" : `\n${indent}`;
  view.dispatch({
    changes: { from: range.from, to: range.to, insert },
    selection: { anchor: range.from + insert.length },
    scrollIntoView: true,
  });
  return true;
};

/**
 * Backspaceでリストを解除します。カーソルが本文の先頭にあるとき、
 * 空項目でも本文があっても、記号だけを消して通常行にします。
 * インデントは残します。選択範囲がある・対象外の場合は
 * falseを返して通常の削除に任せます。
 */
export const removeListMarker: Command = (view) => {
  const { state } = view;
  const range = state.selection.main;
  if (!range.empty) return false;
  const line = state.doc.lineAt(range.from);
  const list = parseListLine(line.text);
  if (!list) return false;
  if (range.from !== line.from + list.markerLength) return false;
  view.dispatch({
    changes: { from: line.from + list.indent.length, to: range.from },
    selection: { anchor: line.from + list.indent.length },
    scrollIntoView: true,
  });
  return true;
};

/**
 * リスト行・続き行の本文開始位置を返します。対象外の行ではnullです。
 * 記号領域と続き行インデントは固定幅の余白で表示され、その中では
 * カーソル位置が変わっても見た目の位置が変わりません。
 */
function listContentStart(state: EditorState, lineNumber: number): number | null {
  const line = state.doc.line(lineNumber);
  const list = parseListLine(line.text);
  if (list) return line.from + list.markerLength;
  const continuation = findContinuationParent(state, lineNumber);
  if (continuation) return line.from + continuation.indentLength;
  return null;
}

/**
 * ←キーで、リスト記号や続き行インデントの中を1文字ずつ進まずに
 * 前の行末へ移動します。カーソル行では記号が通常テキストとして
 * 見えるため、そのままでは記号の中に入っても見た目が動かず、
 * 押しても何も起きていないように見えます。本文先頭・記号の中・
 * 行頭のどこからでも、1回で前の行末へ行きます。先頭行では行頭へ
 * 寄せます。選択範囲がある・対象外の場合は通常の移動に任せます。
 */
export const moveLeftAcrossListMarker: Command = (view) => {
  const { state } = view;
  const range = state.selection.main;
  if (!range.empty) return false;
  const line = state.doc.lineAt(range.from);
  const contentStart = listContentStart(state, line.number);
  if (contentStart === null || range.from > contentStart) return false;
  const target = line.number > 1 ? state.doc.line(line.number - 1).to : line.from;
  if (target === range.from) return true;
  view.dispatch({ selection: { anchor: target }, scrollIntoView: true });
  return true;
};

/**
 * →キーで、記号や続き行インデントの中にいるカーソルを本文先頭へ
 * 1回で移動します（←の逆向きです）。
 * 行末から次行がリスト行・続き行の場合も、次行の行頭で止まらず
 * 本文先頭へ直接行きます。行頭に止まると見た目は本文先頭にいるのに
 * 次の→が隠れた記号・インデントを飛ぶだけになり、動いていないように
 * 見えるためです。対象外は通常の移動に任せます。
 */
export const moveRightAcrossListMarker: Command = (view) => {
  const { state } = view;
  const range = state.selection.main;
  if (!range.empty) return false;
  const line = state.doc.lineAt(range.from);
  const contentStart = listContentStart(state, line.number);
  if (contentStart !== null && range.from < contentStart) {
    view.dispatch({ selection: { anchor: contentStart }, scrollIntoView: true });
    return true;
  }
  if (range.from === line.to && line.number < state.doc.lines) {
    const nextContentStart = listContentStart(state, line.number + 1);
    if (nextContentStart !== null) {
      view.dispatch({ selection: { anchor: nextContentStart }, scrollIntoView: true });
      return true;
    }
  }
  return false;
};

/** 選択範囲が複数行にまたがるか、カーソル行がリスト項目かを判定します。 */
function shouldIndent(state: EditorState): boolean {
  const { from, to } = state.selection.main;
  if (state.doc.lineAt(from).number !== state.doc.lineAt(to).number) return true;
  return parseListLine(state.doc.lineAt(from).text) !== null;
}

/**
 * Tabでリスト行や複数行選択をインデントします。
 * それ以外の行ではfalseを返し、従来のタブ文字挿入に任せます。
 */
export const indentList: Command = (view) => (shouldIndent(view.state) ? indentMore(view) : false);

/** Shift+Tabでインデントを戻します。対象外の行では従来挙動に任せます。 */
export const outdentList: Command = (view) => (shouldIndent(view.state) ? indentLess(view) : false);

/**
 * Ctrl+Bで太字をトグルします。
 * 選択範囲を ** で囲み、既に太字なら外します。
 * 選択がなければ空の **** を入れてカーソルを中央に置きます。
 */
export const toggleBold: Command = (view) => {
  const { state } = view;
  const spec = state.changeByRange((range) => {
    const doc = state.doc;
    if (range.empty) {
      const before = doc.sliceString(Math.max(0, range.from - 2), range.from);
      const after = doc.sliceString(range.from, range.from + 2);
      if (before === "**" && after === "**") {
        return {
          changes: [
            { from: range.from - 2, to: range.from },
            { from: range.from, to: range.from + 2 },
          ],
          range: EditorSelection.cursor(range.from - 2),
        };
      }
      return {
        changes: { from: range.from, insert: "****" },
        range: EditorSelection.cursor(range.from + 2),
      };
    }

    const selected = doc.sliceString(range.from, range.to);
    if (selected.length >= 4 && selected.startsWith("**") && selected.endsWith("**")) {
      return {
        changes: [
          { from: range.from, to: range.from + 2 },
          { from: range.to - 2, to: range.to },
        ],
        range: EditorSelection.range(range.from, range.to - 4),
      };
    }
    const before = doc.sliceString(Math.max(0, range.from - 2), range.from);
    const after = doc.sliceString(range.to, range.to + 2);
    if (before === "**" && after === "**") {
      return {
        changes: [
          { from: range.from - 2, to: range.from },
          { from: range.to, to: range.to + 2 },
        ],
        range: EditorSelection.range(range.from - 2, range.to - 2),
      };
    }
    return {
      changes: [
        { from: range.from, insert: "**" },
        { from: range.to, insert: "**" },
      ],
      range: EditorSelection.range(range.from + 2, range.to + 2),
    };
  });
  view.dispatch({ ...spec, scrollIntoView: true });
  return true;
};

/** 開いてよいURLか（http / httpsのみ）を判定します。 */
export function isOpenableUrl(text: string): boolean {
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * 指定位置にあるリンクのURLを返します。
 * Markdownリンク [文字](URL) と裸URLの両方に対応し、
 * http / https以外（相対パスや他スキーム）はnullを返します。
 */
export function findLinkUrlAt(state: EditorState, position: number): string | null {
  const tree = ensureSyntaxTree(state, state.doc.length, 5000);
  if (!tree) return null;
  let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(position, 1);
  while (node) {
    if (node.name === "Link") {
      const urlNode = node.getChild("URL");
      if (urlNode) {
        const url = state.doc.sliceString(urlNode.from, urlNode.to);
        return isOpenableUrl(url) ? url : null;
      }
      return null;
    }
    if (node.name === "URL" && node.parent?.name !== "Link") {
      // 裸URLです。文末の句読点などはリンクに含めません（装飾側と同じ扱い）。
      let end = node.to;
      while (
        end > node.from &&
        "。、！？）」』】,.!?;:".includes(state.doc.sliceString(end - 1, end))
      ) {
        end -= 1;
      }
      if (position > end) return null;
      const url = state.doc.sliceString(node.from, end);
      return isOpenableUrl(url) ? url : null;
    }
    node = node.parent;
  }
  return null;
}

/** URLを既定のブラウザで開きます。Tauri外（開発時のブラウザ表示）では新規タブに落とします。 */
async function openExternalUrl(url: string): Promise<void> {
  try {
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

/**
 * マウスイベントの位置にあるリンクのURLを返します。
 * リンク装飾は開けるURLをdata属性に持っているため、まずイベント対象の
 * 要素から直接読みます。Markdownリンクは記号部分が隠れて表示され、
 * 座標やDOM位置からの変換では隠れた範囲の外に着地してリンク外と
 * 判定されることがあるため、位置変換は最後の手段にします。
 */
export function findLinkUrlAtEvent(view: EditorView, event: MouseEvent): string | null {
  const target = event.target;
  if (target instanceof Element) {
    const linkElement = target.closest(".memo-md-link");
    if (linkElement && view.dom.contains(linkElement)) {
      const url = linkElement.getAttribute("data-link-url");
      if (url && isOpenableUrl(url)) return url;
      const position = view.posAtDOM(linkElement, 0);
      const urlAtPosition = findLinkUrlAt(view.state, position);
      if (urlAtPosition) return urlAtPosition;
    }
  }
  const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (position === null) return null;
  return findLinkUrlAt(view.state, position);
}

/** リンクのホバー状態が変わったときに呼ばれるコールバックです。 */
export type LinkHoverHandler = (url: string | null) => void;

/**
 * Ctrl+クリック（macOSではCmd+クリック）でリンクを開き、
 * ホバー中のリンクURLを通知します。
 * Ctrlを押している間だけポインターカーソルにし、通常クリックは
 * カーソル移動のままにします。
 */
function linkMouseHandler(onHoverLink?: LinkHoverHandler): Extension {
  let hoveredUrl: string | null = null;
  let modifierDown = false;
  let lastView: EditorView | null = null;

  function update(view: EditorView, url: string | null) {
    lastView = view;
    if (url !== hoveredUrl) {
      hoveredUrl = url;
      onHoverLink?.(url);
    }
    view.dom.classList.toggle("memo-link-pointer", modifierDown && hoveredUrl !== null);
  }

  const handlers = EditorView.domEventHandlers({
    mousedown(event, view) {
      if (!(event.ctrlKey || event.metaKey) || event.button !== 0) return false;
      const url = findLinkUrlAtEvent(view, event);
      if (!url) return false;
      event.preventDefault();
      void openExternalUrl(url);
      return true;
    },
    mousemove(event, view) {
      modifierDown = event.ctrlKey || event.metaKey;
      const target = event.target;
      const onLink = target instanceof Element && target.closest(".memo-md-link") !== null;
      // リンク上でもホバー中でもない移動では、判定を省きます。
      if (!onLink && hoveredUrl === null) {
        view.dom.classList.remove("memo-link-pointer");
        return false;
      }
      update(view, onLink ? findLinkUrlAtEvent(view, event) : null);
      return false;
    },
    mouseleave(_event, view) {
      modifierDown = false;
      update(view, null);
      return false;
    },
    keydown(event, view) {
      if (event.key === "Control" || event.key === "Meta") {
        modifierDown = true;
        update(view, hoveredUrl);
      }
      return false;
    },
    keyup(event, view) {
      if (event.key === "Control" || event.key === "Meta") {
        modifierDown = false;
        update(view, hoveredUrl);
      }
      return false;
    },
    blur(_event, view) {
      modifierDown = false;
      update(view, null);
      return false;
    },
  });

  // エディタにフォーカスがないままCtrlを押した場合もポインターを切り替えます。
  const modifierWatcher = ViewPlugin.fromClass(
    class {
      private readonly onKeyDown = (event: KeyboardEvent) => {
        if ((event.key === "Control" || event.key === "Meta") && lastView) {
          modifierDown = true;
          update(lastView, hoveredUrl);
        }
      };
      private readonly onKeyUp = (event: KeyboardEvent) => {
        if ((event.key === "Control" || event.key === "Meta") && lastView) {
          modifierDown = false;
          update(lastView, hoveredUrl);
        }
      };
      private readonly onWindowBlur = () => {
        modifierDown = false;
        if (lastView) update(lastView, null);
      };

      constructor() {
        window.addEventListener("keydown", this.onKeyDown);
        window.addEventListener("keyup", this.onKeyUp);
        window.addEventListener("blur", this.onWindowBlur);
      }

      destroy() {
        window.removeEventListener("keydown", this.onKeyDown);
        window.removeEventListener("keyup", this.onKeyUp);
        window.removeEventListener("blur", this.onWindowBlur);
      }
    },
  );

  return [handlers, modifierWatcher];
}

/** 入力補助の拡張一式です。ライブ表示と一緒に有効化します。 */
export function markdownInput(onHoverLink?: LinkHoverHandler): Extension {
  return [
    // インデントの単位は半角スペース4つです（リストの入れ子に合わせます）。
    indentUnit.of(" ".repeat(LIST_INDENT_SPACES)),
    Prec.highest(
      keymap.of([
        { key: "Mod-b", run: toggleBold, preventDefault: true },
        { key: "Enter", run: continueList },
        { key: "Shift-Enter", run: insertListContinuation },
        { key: "Backspace", run: removeListMarker },
        { key: "ArrowLeft", run: moveLeftAcrossListMarker },
        { key: "ArrowRight", run: moveRightAcrossListMarker },
        { key: "Tab", run: indentList },
        { key: "Shift-Tab", run: outdentList },
      ]),
    ),
    linkMouseHandler(onHoverLink),
  ];
}
