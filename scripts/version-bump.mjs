import { spawnSync } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// バージョンが書かれているファイル。途中失敗時はこの4つを変更前へ戻し、
// 同じ引数で再実行できる状態にする（npm version は同じ版への再実行を弾くため）。
const versionFiles = [
  "package.json",
  "package-lock.json",
  path.join("src-tauri", "Cargo.toml"),
  path.join("src-tauri", "Cargo.lock"),
];

const cargoTomlRelativePath = path.join("src-tauri", "Cargo.toml");
const packageVersionPattern = /(^\[package\][\s\S]*?^version\s*=\s*")[^"]+("[ \t]*)/m;

function runCommand(command, args, cwd, { quiet = false } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: quiet ? "pipe" : "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const error = new Error(`${command} ${args.join(" ")} が失敗しました。`);
    error.exitCode = result.status ?? 1;
    throw error;
  }
}

async function snapshotVersionFiles(projectRoot) {
  const snapshot = new Map();
  for (const relativePath of versionFiles) {
    try {
      snapshot.set(relativePath, await readFile(path.join(projectRoot, relativePath), "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      snapshot.set(relativePath, null);
    }
  }
  return snapshot;
}

async function restoreVersionFiles(projectRoot, snapshot) {
  for (const [relativePath, content] of snapshot) {
    const filePath = path.join(projectRoot, relativePath);
    if (content === null) {
      await rm(filePath, { force: true });
    } else {
      await writeFile(filePath, content, "utf8");
    }
  }
}

/**
 * package.json・Cargo.toml・両ロックファイルのバージョンを揃える。
 * 変更を始める前に失敗しそうな箇所（Cargo.toml の形式、cargo の有無）を
 * 確認し、それでも途中で失敗した場合は全ファイルを変更前へ戻す。
 */
export async function bumpVersion({ projectRoot, requestedVersion, npmCli, run = runCommand }) {
  const snapshot = await snapshotVersionFiles(projectRoot);
  const cargoToml = snapshot.get(cargoTomlRelativePath);
  if (cargoToml === null || !packageVersionPattern.test(cargoToml)) {
    throw new Error("Cargo.tomlの[package] versionを更新できませんでした。");
  }
  // cargo が無い環境では、バージョンだけ上がった状態を作る前に止める。
  try {
    await run("cargo", ["--version"], projectRoot, { quiet: true });
  } catch {
    throw new Error("cargoが見つかりません。RustのインストールとPATHを確認してください。");
  }

  try {
    await run(
      process.execPath,
      [npmCli, "version", requestedVersion, "--no-git-tag-version"],
      projectRoot,
    );

    const packageJson = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
    if (!packageJson.version) {
      throw new Error("package.jsonのバージョンを読み取れませんでした。");
    }

    await writeFile(
      path.join(projectRoot, cargoTomlRelativePath),
      cargoToml.replace(packageVersionPattern, `$1${packageJson.version}$2`),
      "utf8",
    );

    // Cargo.lock の自パッケージの版だけを更新する。コンパイルはしない。
    await run(
      "cargo",
      ["update", "--workspace", "--offline", "--manifest-path", cargoTomlRelativePath],
      projectRoot,
    );

    return packageJson.version;
  } catch (error) {
    try {
      await restoreVersionFiles(projectRoot, snapshot);
    } catch (restoreError) {
      throw new Error(
        `バージョン更新に失敗し、変更前の状態へも戻せませんでした。git diffで確認してください。（${restoreError.message}）`,
        { cause: error },
      );
    }
    error.message +=
      "\nバージョン関連ファイルは変更前の状態に戻しました。原因を直して同じ引数で再実行できます。";
    throw error;
  }
}

async function main() {
  const requestedVersion = process.argv[2];
  if (!requestedVersion) {
    console.error("使い方: npm run version:bump -- <major|minor|patch|バージョン>");
    process.exit(1);
  }

  const npmCli = process.env.npm_execpath;
  if (!npmCli) {
    console.error("このスクリプトはnpm runから実行してください。");
    process.exit(1);
  }

  const projectRoot = fileURLToPath(new URL("../", import.meta.url));
  try {
    const version = await bumpVersion({ projectRoot, requestedVersion, npmCli });
    console.log(`npm・Tauri・Cargoのバージョンを${version}に揃えました。`);
    console.log(`リリースタグは v${version} を使用してください。`);
  } catch (error) {
    console.error(error.message);
    process.exit(error.exitCode ?? 1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
