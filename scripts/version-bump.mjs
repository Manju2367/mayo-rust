import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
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

const npmResult = spawnSync(
  process.execPath,
  [npmCli, "version", requestedVersion, "--no-git-tag-version"],
  { cwd: projectRoot, stdio: "inherit" },
);
if (npmResult.error) throw npmResult.error;
if (npmResult.status !== 0) process.exit(npmResult.status ?? 1);

const packageJsonPath = path.join(projectRoot, "package.json");
const cargoTomlPath = path.join(projectRoot, "src-tauri", "Cargo.toml");
const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
const cargoToml = await readFile(cargoTomlPath, "utf8");
const packageVersionPattern = /(^\[package\][\s\S]*?^version\s*=\s*")[^"]+("[ \t]*)/m;

if (!packageVersionPattern.test(cargoToml)) {
  throw new Error("Cargo.tomlの[package] versionを更新できませんでした。");
}

await writeFile(
  cargoTomlPath,
  cargoToml.replace(packageVersionPattern, `$1${packageJson.version}$2`),
  "utf8",
);

const cargoResult = spawnSync(
  "cargo",
  ["check", "--manifest-path", path.join("src-tauri", "Cargo.toml")],
  { cwd: projectRoot, stdio: "inherit" },
);
if (cargoResult.error) throw cargoResult.error;
if (cargoResult.status !== 0) process.exit(cargoResult.status ?? 1);

console.log(`npm・Tauri・Cargoのバージョンを${packageJson.version}に揃えました。`);
console.log(`リリースタグは v${packageJson.version} を使用してください。`);
