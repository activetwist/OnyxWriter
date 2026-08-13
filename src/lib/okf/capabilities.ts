import type { OkfDeclaredVersion } from "./types";

export const OKF_READ_VERSIONS = ["0.1", "0.2"] as const;
export const OKF_AUTHOR_VERSION = "0.2" as const;

export interface OkfCapabilities {
  reads: readonly ["0.1", "0.2"];
  authors: "0.2";
  preservesUnknownFrontmatter: true;
  explicitActorRequired: true;
}

export const OKF_CAPABILITIES: OkfCapabilities = {
  reads: OKF_READ_VERSIONS,
  authors: OKF_AUTHOR_VERSION,
  preservesUnknownFrontmatter: true,
  explicitActorRequired: true,
};

export function declaredOkfVersion(rawRootIndex: string | undefined): OkfDeclaredVersion {
  if (!rawRootIndex) return "undeclared";
  const match = rawRootIndex.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return "undeclared";
  const version = match[1].match(/^okf_version:\s*["']?([^\s"']+)["']?\s*$/m)?.[1];
  if (!version) return "undeclared";
  return version === "0.1" || version === "0.2" ? version : "unknown";
}

export function okfCapabilityMatrix(bundleVersion: OkfDeclaredVersion): string {
  return [`Reads: OKF ${OKF_READ_VERSIONS.join(", ")}`, `Authors: OKF ${OKF_AUTHOR_VERSION}`, `This bundle declares: ${bundleVersion}`].join("\n");
}
