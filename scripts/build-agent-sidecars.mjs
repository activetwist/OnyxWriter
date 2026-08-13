#!/usr/bin/env node
import { chmod, mkdir, rename, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = resolve(HERE, "..");
export const BINARIES_DIR = join(PROJECT_ROOT, "src-tauri", "binaries");

export const TARGETS = Object.freeze({
  "aarch64-apple-darwin": { bunTarget: "bun-darwin-arm64", extension: "" },
  "x86_64-unknown-linux-gnu": { bunTarget: "bun-linux-x64-baseline", extension: "" },
  "x86_64-pc-windows-msvc": { bunTarget: "bun-windows-x64-baseline", extension: ".exe" },
  "aarch64-pc-windows-msvc": { bunTarget: "bun-windows-arm64", extension: ".exe" },
});

const ENTRIES = Object.freeze([
  { name: "onyx", source: join(PROJECT_ROOT, "bin", "onyx.mjs") },
  { name: "onyx-mcp", source: join(PROJECT_ROOT, "src", "mcp", "onyx-mcp.mjs") },
]);

export function hostTarget(platform = process.platform, arch = process.arch) {
  const key = `${platform}:${arch}`;
  const targets = {
    "darwin:arm64": "aarch64-apple-darwin",
    "linux:x64": "x86_64-unknown-linux-gnu",
    "win32:x64": "x86_64-pc-windows-msvc",
    "win32:arm64": "aarch64-pc-windows-msvc",
  };
  const target = targets[key];
  if (!target) throw new Error(`Unsupported build host: ${key}. Pass --target with a contracted target triple.`);
  return target;
}

export function requestedTarget(argv = process.argv.slice(2), env = process.env) {
  const inline = argv.find((value) => value.startsWith("--target="));
  const separateIndex = argv.indexOf("--target");
  const value = inline?.slice("--target=".length) ?? (separateIndex >= 0 ? argv[separateIndex + 1] : undefined) ?? env.TAURI_ENV_TARGET_TRIPLE ?? hostTarget();
  if (!value || !TARGETS[value]) {
    throw new Error(`Unsupported target ${value ?? "(missing)"}. Supported targets: ${Object.keys(TARGETS).join(", ")}`);
  }
  return value;
}

export function artifactPath(name, target) {
  const config = TARGETS[target];
  if (!config) throw new Error(`Unsupported target ${target}.`);
  return join(BINARIES_DIR, `${name}-${target}${config.extension}`);
}

export async function buildSidecars(target = requestedTarget()) {
  const config = TARGETS[target];
  const require = createRequire(import.meta.url);
  const bunPackage = require.resolve("bun/package.json");
  const bunExecutable = join(dirname(bunPackage), "bin", "bun.exe");
  const finalPaths = ENTRIES.map(({ name }) => artifactPath(name, target));
  const temporaryPaths = finalPaths.map((finalPath) => config.extension ? `${finalPath.slice(0, -config.extension.length)}.partial${config.extension}` : `${finalPath}.partial`);
  const sourceMapPaths = ENTRIES.map(({ name }) => join(BINARIES_DIR, `${name}.js.map`));

  await mkdir(BINARIES_DIR, { recursive: true });
  await Promise.all([...finalPaths, ...temporaryPaths, ...sourceMapPaths].map((file) => rm(file, { force: true })));

  try {
    for (let index = 0; index < ENTRIES.length; index += 1) {
      const entry = ENTRIES[index];
      const temporaryPath = temporaryPaths[index];
      const result = spawnSync(
        bunExecutable,
        [
          "build",
          "--compile",
          `--target=${config.bunTarget}`,
          "--no-compile-autoload-dotenv",
          "--no-compile-autoload-bunfig",
          "--no-compile-autoload-package-json",
          "--reject-unresolved",
          "--sourcemap=none",
          `--outfile=${temporaryPath}`,
          entry.source,
        ],
        { cwd: PROJECT_ROOT, stdio: "inherit" },
      );
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error(`Bun failed to compile ${entry.name} for ${target} with status ${result.status}.`);
      if (!config.extension) await chmod(temporaryPath, 0o755);
      await rename(temporaryPath, finalPaths[index]);
      await rm(sourceMapPaths[index], { force: true });
    }
  } catch (error) {
    await Promise.all([...finalPaths, ...temporaryPaths, ...sourceMapPaths].map((file) => rm(file, { force: true })));
    throw error;
  }

  process.stdout.write(`${JSON.stringify({ ok: true, target, artifacts: finalPaths }, null, 2)}\n`);
  return finalPaths;
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invokedPath === import.meta.url) {
  buildSidecars().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
