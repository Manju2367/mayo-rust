import { createHash } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// M PLUS 2 Bold / ExtraBoldはリポジトリに含めず、公式リポジトリの固定コミットから取得します。
// ライセンスはSIL Open Font License 1.1で、public/MPLUS2-OFL.txtに同梱しています。
const FONT_BASE_URL =
  "https://raw.githubusercontent.com/coz-m/MPLUS_FONTS/34b54fff61c86537aa4bcc176225e92d5825b00b/fonts/MPLUS2/otf";
const FONTS = [
  {
    name: "M PLUS 2 Bold",
    fileName: "MPLUS2-Bold.otf",
    sha256: "23f794d67632162860149ddf8f1a65dde4e689a7fb72853e5458e3f7c6052b1e",
  },
  {
    name: "M PLUS 2 ExtraBold",
    fileName: "MPLUS2-ExtraBold.otf",
    sha256: "404116e44170c544409dc5064ff3c67d313ffc68112ff618cf618c2a0c716e13",
  },
];

const projectRoot = fileURLToPath(new URL("../", import.meta.url));

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

async function hasExpectedFont(font, destinationPath) {
  try {
    return sha256(await readFile(destinationPath)) === font.sha256;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function fetchFont(font) {
  const destinationPath = path.join(projectRoot, "public", font.fileName);

  if (await hasExpectedFont(font, destinationPath)) {
    console.log(`${font.name}は取得済みです。`);
    return;
  }

  let response;
  try {
    response = await fetch(`${FONT_BASE_URL}/${font.fileName}`, {
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new Error(
      `${font.name}を取得できませんでした。初回取得にはネットワーク接続が必要です。` +
        "接続後に `npm run fetch:font` を実行してください。",
      { cause: error },
    );
  }
  if (!response.ok) {
    throw new Error(
      `${font.name}の取得に失敗しました（HTTP ${response.status}）。` +
        "時間をおいて `npm run fetch:font` を実行してください。",
    );
  }

  const fontData = Buffer.from(await response.arrayBuffer());
  const actualSha256 = sha256(fontData);
  if (actualSha256 !== font.sha256) {
    throw new Error(
      `取得した${font.name}のSHA-256が期待値と一致しません。` +
        `期待値: ${font.sha256} / 実際: ${actualSha256}`,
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
  console.log(`${font.name}を取得し、SHA-256を検証しました。`);
}

for (const font of FONTS) {
  await fetchFont(font);
}
