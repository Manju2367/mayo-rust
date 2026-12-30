// このファイルはアプリから直接importされず、Astryx CLIへの入力専用です。
// `npm run theme:build` で src/themes/mayo.css 等の生成物を作ります。
// 生成物が古いままではCIのテーマ鮮度チェックで落ちるため、
// ここを変更したら theme:build を実行して生成物もコミットしてください。
import { defineTheme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral";

export const mayoTheme = defineTheme({
  name: "mayo",
  extends: neutralTheme,
  typography: {
    body: { family: "M PLUS 2", fallbacks: '"Yu Gothic UI", sans-serif' },
    heading: { family: "M PLUS 2", fallbacks: '"Yu Gothic UI", sans-serif' },
  },
  tokens: {
    "--color-background-surface": ["#FEFADD", "#26231f"],
    "--color-background-body": ["#151924", "#151924"],
    "--color-background-card": ["#FEFADD", "#26231f"],
    "--color-background-popover": ["#FEFADD", "#26231f"],
    "--color-background-muted": ["#f4f0d6", "#37332e"],
    "--color-accent": ["#d9343d", "#f05b63"],
    "--color-accent-muted": ["#f8dadd", "#512a2d"],
    "--color-text-primary": ["#302d29", "#f5f0df"],
    "--color-text-secondary": ["#716b60", "#c3bcae"],
    "--color-text-accent": ["#c8323a", "#ff858b"],
    "--color-on-accent": ["#ffffff", "#302d29"],
    "--color-border": ["#ece9df", "#554f46"],
    "--color-border-emphasized": ["#d8d0be", "#716b60"],
    "--color-error": ["#a44745", "#f0817e"],
    "--color-success": ["#267653", "#69b88d"],
    "--color-warning": ["#b1782c", "#e4a04f"],
  },
});
