import { createHash } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// M PLUS 2 Boldはリポジトリに含めず、公式リポジトリの固定コミットから取得します。
// ライセンスはSIL Open Font License 1.1で、public/MPLUS2-OFL.txtに同梱しています。
const FONT_URL =
  "https://raw.githubusercontent.com/coz-m/MPLUS_FONTS/34b54fff61c86537aa4bcc176225e92d5825b00b/fonts/MPLUS2/otf/MPLUS2-Bold.otf";
const EXPECTED_SHA256 = "23f794d67632162860149ddf8f1a65dde4e689a7fb72853e5458e3f7c6052b1e";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const destinationPath = path.join(projectRoot, "public", "MPLUS2-Bold.otf");

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

async function hasExpectedFont() {
  try {
    return sha256(await readFile(destinationPath)) === EXPECTED_SHA256;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

if (await hasExpectedFont()) {
  console.log("M PLUS 2 Boldは取得済みです。");
} else {
  let response;
  try {
    response = await fetch(FONT_URL, { signal: AbortSignal.timeout(30_000) });
  } catch (error) {
    throw new Error(
      "M PLUS 2 Boldを取得できませんでした。初回取得にはネットワーク接続が必要です。" +
        "接続後に `npm run fetch:font` を実行してください。",
      { cause: error },
    );
  }
  if (!response.ok) {
    throw new Error(
      `M PLUS 2 Boldの取得に失敗しました（HTTP ${response.status}）。` +
        "時間をおいて `npm run fetch:font` を実行してください。",
    );
  }

  const fontData = Buffer.from(await response.arrayBuffer());
  const actualSha256 = sha256(fontData);
  if (actualSha256 !== EXPECTED_SHA256) {
    throw new Error(
      "取得したM PLUS 2 BoldのSHA-256が期待値と一致しません。" +
        `期待値: ${EXPECTED_SHA256} / 実際: ${actualSha256}`,
    );
  }

  const temporaryPath = `${destinationPath}.tmp-${process.pid}`;
  try {
    await writeFile(temporaryPath, fontData);
    await rename(temporaryPath, destinationPath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
  console.log("M PLUS 2 Boldを取得し、SHA-256を検証しました。");
}
