import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // distはビルド生成物、src/themesはAstryxの生成ファイルです。
  { ignores: ["dist", "src-tauri", "src/themes"] },
  {
    files: ["src/**/*.{ts,tsx}"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // React Compiler前提の新しいルールは、refをpropsで渡す・レンダー中にrefへ同期する
      // 現在の書き方と合わないため無効化します。rules-of-hooksとexhaustive-depsは有効です。
      "react-hooks/refs": "off",
      "react-hooks/immutability": "off",
      "react-hooks/set-state-in-effect": "off",
      // フッターの全角スペース区切りなど、JSXテキスト中の空白は意図した表示です。
      "no-irregular-whitespace": ["error", { skipJSXText: true }],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { varsIgnorePattern: "^_", argsIgnorePattern: "^_" },
      ],
    },
  },
);
