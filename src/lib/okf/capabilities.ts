import type { OkfDeclaredVersion } from "./types";

// Desktop (browser runtime) source of truth for OKF versions. The Node core mirrors these in
// src/lib/onyx-core/nodeRuntime.mjs; a parity test keeps the two runtimes identical.
export const OKF_READ_VERSIONS = ["0.1", "0.2", "0.3"] as const;
export const OKF_AUTHOR_VERSION = "0.3" as const;
/** Declared versions that receive governed authoring: generated stamp, managed-frontmatter preservation, unset validation. */
export const OKF_GOVERNED_VERSIONS = ["0.2", "0.3"] as const;

export type OkfReadVersion = (typeof OKF_READ_VERSIONS)[number];
export type OkfGovernedVersion = (typeof OKF_GOVERNED_VERSIONS)[number];

export function isGovernedOkfVersion(version: OkfDeclaredVersion): version is OkfGovernedVersion {
  return (OKF_GOVERNED_VERSIONS as readonly string[]).includes(version);
}

export interface OkfCapabilities {
  reads: typeof OKF_READ_VERSIONS;
  authors: typeof OKF_AUTHOR_VERSION;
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
  return (OKF_READ_VERSIONS as readonly string[]).includes(version) ? (version as OkfReadVersion) : "unknown";
}

export function okfCapabilityMatrix(bundleVersion: OkfDeclaredVersion): string {
  return [`Reads: OKF ${OKF_READ_VERSIONS.join(", ")}`, `Authors: OKF ${OKF_AUTHOR_VERSION}`, `This bundle declares: ${bundleVersion}`].join("\n");
}
