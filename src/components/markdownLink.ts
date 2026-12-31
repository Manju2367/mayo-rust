import type { EditorState, Extension } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { openUrl } from "@tauri-apps/plugin-opener";
import { collectMarkdownElements } from "./markdownElements";
import { isOpenableUrl } from "./markdownShared";

/**
 * Markdownリンクと裸URLの判定・ホバー・Ctrl+クリックで開く挙動です。
 * 入力補助（markdownInput）から切り出し、Tauri openerへの依存を
 * このファイルに閉じ込めます。
 */

/**
 * 指定位置にあるリンクのURLを返します。
 * Markdownリンク [文字](URL) と裸URLの両方に対応し、
 * http / https以外（相対パスや他スキーム）はnullを返します。
 * 判定は表示・検索と同じ要素抽出（collectMarkdownElements）から引くため、
 * 引用内・表内・画像・自動リンク・参照リンク定義のURLは開けず、
 * ホバー表示（data-link-url）とも一致します。
 */
export function findLinkUrlAt(state: EditorState, position: number): string | null {
  const tree = ensureSyntaxTree(state, state.doc.length, 5000);
  if (!tree) return null;
  for (const element of collectMarkdownElements(tree, state.doc)) {
    if (element.kind === "link") {
      // 記号部分も含めた要素全体が対象です。終端ちょうどはリンクの外です。
      if (position >= element.from && position < element.to) {
        return element.url && isOpenableUrl(element.url) ? element.url : null;
      }
    } else if (element.kind === "bareUrl") {
      // 裸URLは末尾の句読点を除いた範囲が対象で、終端ちょうども含みます
      // （最後の文字の右側をクリックした場合に開けるようにするためです）。
      if (position >= element.from && position <= element.to) {
        return isOpenableUrl(element.url) ? element.url : null;
      }
    }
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
export function linkMouseHandler(onHoverLink?: LinkHoverHandler): Extension {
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
