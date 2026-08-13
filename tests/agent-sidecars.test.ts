import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
// @ts-expect-error Build helpers are executable .mjs modules shared with package scripts.
import { artifactPath, hostTarget, requestedTarget, TARGETS } from "../scripts/build-agent-sidecars.mjs";

describe("standalone agent sidecars", () => {
  it("maps only the contracted target matrix", () => {
    expect(Object.keys(TARGETS)).toEqual([
      "aarch64-apple-darwin",
      "x86_64-unknown-linux-gnu",
      "x86_64-pc-windows-msvc",
      "aarch64-pc-windows-msvc",
    ]);
    expect(requestedTarget(["--target", "aarch64-apple-darwin"], {})).toBe("aarch64-apple-darwin");
    expect(() => requestedTarget(["--target=unsupported"], {})).toThrow("Unsupported target");
  });

  it("runs a built host CLI without a Node path", () => {
    const target = hostTarget();
    const cli = artifactPath("onyx", target);
    if (!existsSync(cli)) return;
    const result = spawnSync(cli, ["--version"], {
      cwd: "/tmp",
      env: { ...process.env, PATH: "/usr/bin:/bin", NODE_PATH: "", BUN_INSTALL: "" },
      encoding: "utf8",
      timeout: 15_000,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe("0.1.16");
  });
});
