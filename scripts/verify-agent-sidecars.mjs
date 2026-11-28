#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import packageMetadata from "../package.json" with { type: "json" };
import { artifactPath, hostTarget, requestedTarget, TARGETS } from "./build-agent-sidecars.mjs";

const NAMES = ["onyx", "onyx-mcp"];

export async function verifySidecars(target = requestedTarget()) {
  const artifacts = [];
  for (const name of NAMES) {
    const file = artifactPath(name, target);
    const info = await stat(file);
    if (!info.isFile() || info.size === 0) throw new Error(`${file} is not a non-empty file.`);
    if (!TARGETS[target].extension && (info.mode & 0o111) === 0) throw new Error(`${file} is not executable.`);
    const bytes = await readFile(file);
    assertExecutableTarget(bytes, target, file);
    artifacts.push({ name, file, bytes: info.size });
  }

  if (target === hostTarget()) verifyRuntime(target);
  const result = { ok: true, target, version: packageMetadata.version, artifacts };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return result;
}

export function assertExecutableTarget(bytes, target, file = "artifact") {
  if (target.endsWith("apple-darwin")) {
    if (bytes.length < 8 || bytes.readUInt32LE(0) !== 0xfeedfacf) throw new Error(`${file} is not a 64-bit Mach-O executable.`);
    const expectedCpu = target.startsWith("aarch64") ? 0x0100000c : 0x01000007;
    if (bytes.readUInt32LE(4) !== expectedCpu) throw new Error(`${file} has the wrong Mach-O CPU type.`);
    return;
  }
  if (target.includes("linux")) {
    if (bytes.length < 20 || bytes.subarray(0, 4).toString("hex") !== "7f454c46") throw new Error(`${file} is not an ELF executable.`);
    const expectedMachine = target.startsWith("aarch64") ? 183 : 62;
    if (bytes.readUInt16LE(18) !== expectedMachine) throw new Error(`${file} has the wrong ELF machine type.`);
    return;
  }
  if (target.includes("windows")) {
    if (bytes.length < 64 || bytes.subarray(0, 2).toString("ascii") !== "MZ") throw new Error(`${file} is not a PE executable.`);
    const peOffset = bytes.readUInt32LE(0x3c);
    if (bytes.subarray(peOffset, peOffset + 4).toString("hex") !== "50450000") throw new Error(`${file} has no PE signature.`);
    const expectedMachine = target.startsWith("aarch64") ? 0xaa64 : 0x8664;
    if (bytes.readUInt16LE(peOffset + 4) !== expectedMachine) throw new Error(`${file} has the wrong PE machine type.`);
  }
}

function verifyRuntime(target) {
  const sanitizedEnv = { ...process.env, PATH: "/usr/bin:/bin", NODE_PATH: "", BUN_INSTALL: "" };
  const cli = artifactPath("onyx", target);
  const mcp = artifactPath("onyx-mcp", target);
  const version = spawnSync(cli, ["--version"], { cwd: "/tmp", env: sanitizedEnv, encoding: "utf8", timeout: 15_000 });
  assertSuccess(version, "onyx --version");
  if (version.stdout.trim() !== packageMetadata.version) throw new Error(`CLI version ${version.stdout.trim()} does not match ${packageMetadata.version}.`);

  const fixture = mkdtempSync(join(tmpdir(), "onyx-sidecar-verify-"));
  try {
    writeFileSync(join(fixture, "index.md"), "---\nokf_version: \"0.1\"\n---\n\n# Sidecar verification\n", "utf8");
    const validation = spawnSync(cli, ["bundle", "validate", "--root", fixture, "--json"], { cwd: "/tmp", env: sanitizedEnv, encoding: "utf8", timeout: 30_000 });
    assertSuccess(validation, "onyx bundle validate");
    if (!JSON.parse(validation.stdout).ok) throw new Error("Compiled CLI fixture validation did not report ok=true.");

    const changes = spawnSync(cli, ["changes", "--root", fixture, "--since", "2026-01-01T00:00:00Z", "--json"], {
      cwd: "/tmp", env: sanitizedEnv, encoding: "utf8", timeout: 30_000,
    });
    assertSuccess(changes, "onyx changes");
    const changePayload = JSON.parse(changes.stdout);
    if (!changePayload.ok || changePayload.counts?.total !== 0 || !changePayload.nextCursor) {
      throw new Error("Compiled CLI change query did not return an empty cursor-bearing feed.");
    }

    const actor = "process:sidecar-verifier";
    const created = spawnSync(cli, ["doc", "create", "--root", fixture, "--path", "probe.md", "--title", "Probe", "--actor", actor, "--json"], {
      cwd: "/tmp", env: sanitizedEnv, encoding: "utf8", timeout: 30_000,
    });
    assertSuccess(created, "onyx doc create actor audit probe");
    const refused = spawnSync(cli, ["doc", "create", "--root", fixture, "--path", "probe.md", "--title", "Collision", "--actor", actor, "--json"], {
      cwd: "/tmp", env: sanitizedEnv, encoding: "utf8", timeout: 30_000,
    });
    if (refused.status === 0) throw new Error("Compiled CLI collision probe unexpectedly succeeded.");
    if (JSON.parse(refused.stderr).code !== "exists") throw new Error("Compiled CLI collision probe did not return exists.");
    const auditRecords = readFileSync(join(fixture, ".onyx-agent-audit.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    if (auditRecords.length !== 3) throw new Error(`Expected three audit records; received ${auditRecords.length}.`);
    if (auditRecords.some((record) => record.actor !== actor)) throw new Error("Compiled CLI audit records lost actor identity.");
    if (auditRecords.at(-1)?.result !== "error" || auditRecords.at(-1)?.code !== "exists" || !auditRecords.at(-1)?.reason) {
      throw new Error("Compiled CLI refusal did not persist a typed sanitized audit record.");
    }
    const completed = spawnSync(cli, ["changes", "--root", fixture, "--since", changePayload.nextCursor, "--json"], {
      cwd: "/tmp", env: sanitizedEnv, encoding: "utf8", timeout: 30_000,
    });
    assertSuccess(completed, "onyx changes actor audit probe");
    const completedPayload = JSON.parse(completed.stdout);
    if (completedPayload.counts?.total !== 2 || completedPayload.changes.some((change) => change.result === "error")) {
      throw new Error("Compiled CLI change feed treated a refusal as a completed change.");
    }
    const drained = spawnSync(cli, ["changes", "--root", fixture, "--since", completedPayload.nextCursor, "--json"], {
      cwd: "/tmp", env: sanitizedEnv, encoding: "utf8", timeout: 30_000,
    });
    assertSuccess(drained, "onyx changes refusal cursor continuation");
    if (JSON.parse(drained.stdout).counts?.total !== 0) throw new Error("Compiled CLI cursor did not advance across the refusal record.");

    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "onyx.bundle.info", arguments: {} } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "onyx.changes", arguments: { since: completedPayload.nextCursor } } },
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "onyx.impact", arguments: { since: completedPayload.nextCursor } } },
    ];
    const response = spawnSync(mcp, ["--root", fixture], {
      cwd: "/tmp",
      env: sanitizedEnv,
      input: `${requests.map((request) => JSON.stringify(request)).join("\n")}\n`,
      encoding: "utf8",
      timeout: 30_000,
    });
    assertSuccess(response, "onyx-mcp smoke");
    const messages = response.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
    if (messages.length !== 5) throw new Error(`Expected 5 MCP responses; received ${messages.length}.`);
    if (messages[0]?.result?.serverInfo?.version !== packageMetadata.version) throw new Error("MCP version does not match application version.");
    if (messages[1]?.result?.tools?.length !== 15) throw new Error(`Expected 15 MCP tools; received ${messages[1]?.result?.tools?.length ?? 0}.`);
    if (!messages[2]?.result?.content?.[0]?.text) throw new Error("MCP read-only tool call returned no text content.");
    const mcpChanges = JSON.parse(messages[3]?.result?.content?.[0]?.text ?? "{}");
    const mcpImpact = JSON.parse(messages[4]?.result?.content?.[0]?.text ?? "{}");
    if (mcpChanges.counts?.total !== 0 || mcpChanges.nextCursor !== completedPayload.nextCursor) throw new Error("MCP cursor continuation did not preserve the empty change feed.");
    if (mcpImpact.counts?.total !== 0 || mcpImpact.nextCursor !== completedPayload.nextCursor || mcpImpact.impactMode !== "current-graph") {
      throw new Error("MCP impact cursor continuation did not preserve the empty current-graph feed.");
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

function assertSuccess(result, label) {
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${label} failed with status ${result.status}: ${result.stderr}`);
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invokedPath === import.meta.url) {
  verifySidecars().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
