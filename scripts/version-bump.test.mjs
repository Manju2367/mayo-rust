import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bumpVersion } from "./version-bump.mjs";

const initialFiles = {
  "package.json": '{\n  "name": "mayo-rust",\n  "version": "0.7.1"\n}\n',
  "package-lock.json": '{\n  "name": "mayo-rust",\n  "version": "0.7.1"\n}\n',
  [path.join("src-tauri", "Cargo.toml")]:
    '[package]\nname = "mayo-rust"\nversion = "0.7.1"\n\n[dependencies]\nserde = "1"\n',
  [path.join("src-tauri", "Cargo.lock")]: '[[package]]\nname = "mayo-rust"\nversion = "0.7.1"\n',
};

let projectRoot;

beforeEach(async () => {
  projectRoot = await mkdtemp(path.join(tmpdir(), "mayo-version-bump-"));
  await mkdir(path.join(projectRoot, "src-tauri"));
  for (const [relativePath, content] of Object.entries(initialFiles)) {
    await writeFile(path.join(projectRoot, relativePath), content, "utf8");
  }
});

afterEach(async () => {
  await rm(projectRoot, { recursive: true, force: true });
});

async function readVersionFiles() {
  const contents = {};
  for (const relativePath of Object.keys(initialFiles)) {
    contents[relativePath] = await readFile(path.join(projectRoot, relativePath), "utf8");
  }
  return contents;
}

// npm version と cargo update の代わりに、対象ファイルの版だけを書き換える。
function fakeRun({ failCargoUpdate = false } = {}) {
  const calls = [];
  const run = async (command, args, cwd) => {
    calls.push([command, ...args]);
    if (args.includes("version") && args.includes("--no-git-tag-version")) {
      for (const relativePath of ["package.json", "package-lock.json"]) {
        const filePath = path.join(cwd, relativePath);
        const content = await readFile(filePath, "utf8");
        await writeFile(filePath, content.replaceAll("0.7.1", "0.7.2"), "utf8");
      }
    }
    if (command === "cargo" && args[0] === "update") {
      if (failCargoUpdate) throw new Error("cargo update が失敗しました。");
      const filePath = path.join(cwd, "src-tauri", "Cargo.lock");
      const content = await readFile(filePath, "utf8");
      await writeFile(filePath, content.replaceAll("0.7.1", "0.7.2"), "utf8");
    }
  };
  run.calls = calls;
  return run;
}

describe("bumpVersion", () => {
  it("4ファイルすべてのバージョンを揃える", async () => {
    const run = fakeRun();
    const version = await bumpVersion({
      projectRoot,
      requestedVersion: "patch",
      npmCli: "npm-cli.js",
      run,
    });

    expect(version).toBe("0.7.2");
    for (const content of Object.values(await readVersionFiles())) {
      expect(content).toContain("0.7.2");
      expect(content).not.toContain("0.7.1");
    }
    // cargo check（コンパイル）ではなく、ロック更新だけを行う。
    expect(run.calls).toContainEqual([
      "cargo",
      "update",
      "--workspace",
      "--offline",
      "--manifest-path",
      path.join("src-tauri", "Cargo.toml"),
    ]);
  });

  it("途中で失敗したら全ファイルを変更前へ戻し、再実行できる", async () => {
    await expect(
      bumpVersion({
        projectRoot,
        requestedVersion: "patch",
        npmCli: "npm-cli.js",
        run: fakeRun({ failCargoUpdate: true }),
      }),
    ).rejects.toThrow("変更前の状態に戻しました");

    expect(await readVersionFiles()).toEqual(initialFiles);

    const version = await bumpVersion({
      projectRoot,
      requestedVersion: "patch",
      npmCli: "npm-cli.js",
      run: fakeRun(),
    });
    expect(version).toBe("0.7.2");
  });

  it("Cargo.tomlの形式が想定と違う場合は何も変更しない", async () => {
    await writeFile(
      path.join(projectRoot, "src-tauri", "Cargo.toml"),
      '[package]\nname = "mayo-rust"\n',
      "utf8",
    );
    const run = fakeRun();

    await expect(
      bumpVersion({ projectRoot, requestedVersion: "patch", npmCli: "npm-cli.js", run }),
    ).rejects.toThrow("Cargo.tomlの[package] versionを更新できませんでした。");
    expect(run.calls).toEqual([]);
    expect(await readFile(path.join(projectRoot, "package.json"), "utf8")).toBe(
      initialFiles["package.json"],
    );
  });

  it("cargoが無い場合はバージョンを上げる前に止まる", async () => {
    const run = (command, args) => {
      if (command === "cargo" && args[0] === "--version") {
        throw new Error("spawn cargo ENOENT");
      }
      throw new Error("ここへ来てはいけない");
    };

    await expect(
      bumpVersion({ projectRoot, requestedVersion: "patch", npmCli: "npm-cli.js", run }),
    ).rejects.toThrow("cargoが見つかりません");
    expect(await readVersionFiles()).toEqual(initialFiles);
  });
});
