/** Tauriコマンドが文字列で返すエラーも含め、表示できるメッセージを取り出します。 */
export function getErrorMessage(error: unknown, fallback: string): string {
  if (typeof error === "string" && error.trim() !== "") return error;
  if (error instanceof Error && error.message.trim() !== "") return error.message;
  return fallback;
}
