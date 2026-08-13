import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("desktop packaging smoke test", () => {
  it("uses the release product name and generated platform icons", () => {
    const config = JSON.parse(readFileSync(join(process.cwd(), "src-tauri/tauri.conf.json"), "utf8")) as {
      productName: string;
      build: { beforeBuildCommand: string };
      app: { windows: Array<{ title: string }> };
      bundle: { active: boolean; icon: string[]; externalBin: string[] };
    };
    expect(config.productName).toBe("Onyx Writer");
    expect(config.app.windows[0]?.title).toBe("Onyx Writer");
    expect(config.bundle.active).toBe(true);
    expect(config.bundle.icon).toContain("icons/icon.icns");
    expect(config.bundle.icon).toContain("icons/icon.ico");
    expect(config.bundle.externalBin).toEqual(["binaries/onyx", "binaries/onyx-mcp"]);
    expect(config.build.beforeBuildCommand).toBe("npm run build:desktop");
  });

  it("gates every release target on deterministic sidecar generation", () => {
    const packageMetadata = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as { scripts: Record<string, string> };
    const workflow = readFileSync(join(process.cwd(), ".github/workflows/release.yml"), "utf8");
    expect(packageMetadata.scripts["build:desktop"]).toContain("npm run agent:build");
    expect(packageMetadata.scripts["build:desktop"]).toContain("npm run agent:verify");
    expect(workflow).toContain("npm run agent:build -- --target ${{ matrix.sidecarTarget }}");
    expect(workflow).toContain("npm run agent:verify -- --target ${{ matrix.sidecarTarget }}");
    for (const target of [
      "aarch64-apple-darwin",
      "x86_64-unknown-linux-gnu",
      "x86_64-pc-windows-msvc",
      "aarch64-pc-windows-msvc",
    ]) {
      expect(workflow).toContain(`sidecarTarget: "${target}"`);
    }
    expect(workflow).not.toContain("x86_64-apple-darwin");
  });

  it("documents the bundle-versus-app-settings storage boundary", () => {
    const packagingDoc = readFileSync(join(process.cwd(), "docs/release/desktop-packaging.md"), "utf8");
    expect(packagingDoc).toContain("Bundles are user-selected folders");
    expect(packagingDoc).toContain("Imported JSONM systems");
    expect(packagingDoc).toContain("app-data directory");
  });
});
