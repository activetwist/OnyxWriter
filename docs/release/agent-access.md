# Agent Access Release Notes

ROU-057 introduced the first governed local agent-access source surface. ROU-068 packages that surface as standalone executables, and ROU-071 makes standard-directory OKF v0.2 updates lossless for managed frontmatter while adding explicit audited clearing.

## Included

- `onyx` CLI for shell-first workflows.
- `onyx-mcp` MCP stdio sidecar for agent IDEs.
- Governed bundle service primitives for local bundle operations.
- Metadata-only audit log at `.onyx-agent-audit.jsonl`.
- Agent Access settings tab with copyable setup snippets.
- Standalone `onyx` and `onyx-mcp` executables bundled through Tauri `externalBin`.
- Safe macOS Install/Repair action for user-owned `~/.local/bin` command links.
- MCP configuration that points directly at the bundled sidecar.
- Deterministic version reporting shared with local application version `0.1.21`.
- Discoverable OKF capabilities: reads 0.1/0.2, authors 0.2, and reports the configured bundle declaration separately.
- Actor-aware v0.2 create/update schemas across CLI and MCP.
- Typed `actor_required` and `actor_invalid` failures that distinguish absent identity from malformed supplied input while preserving the rejected value in structured data.
- Parsed frontmatter on CLI/MCP document reads, with raw recovery fields retained when parsing fails.
- Lossless update precedence for the seven managed v0.2 fields across body-only and full-document writes.
- Repeatable CLI `--unset FIELD` and MCP `unset` array support with sorted `removedFields` audit evidence and rollback if that audit cannot be recorded.
- Operator-only standard-directory migration through CLI/desktop; no MCP migration apply surface.
- Replayable `onyx changes` / `onyx.changes` queries over complete audit records with caller-owned exact cursors and maintenance classification.
- Current-snapshot `onyx impact` / `onyx.impact` queries that join changed paths to inbound normal/broken document links through one relation mapping.
- Actor-accurate success and failure audit records that keep caller transport separate, require persistence, and preserve the pre-0.1.21 byte boundary without fabricated attribution.

## Local Installation

1. Open **Settings → Agent Access** in the packaged desktop application.
2. Choose **Install command-line tools**.
3. Confirm both tools show `installed`.
4. Open a fresh shell and run `onyx --version`.

The install action never uses `sudo`, edits a shell profile, or overwrites a non-link/unrelated command. Stale links previously managed by another Onyx Writer application bundle can be repaired in place. The current operator's `~/.local/bin` directory is already on the login-shell `PATH`.

MCP clients should use the absolute `onyx-mcp` path generated in Agent Access settings so configuration remains independent of shell `PATH` behavior.

## Scope

The first slice is local-only and intentionally lightweight:

- no HTTP MCP server,
- no localhost port,
- no background daemon,
- no remote storage,
- no account system.

Protected/encrypted bundle commands remain part of the existing CLI surface; packaging does not change their storage or key-handling model.

The locally installed sidecars also power the desktop migration bridge without Node.js or checkout access. Migration is explicit, dry-run-first, checksummed, recoverable, and unavailable for existing encrypted/sealed bundles.

## Known Limitations

- The locally installed macOS ARM64 0.1.21 build is ad-hoc signed. It is not Developer ID signed or notarized, and no 0.1.21 application binary or updater is publicly distributed.
- Public macOS distribution remains gated on the Apple Developer account, nested Developer ID signing, Hardened Runtime validation, and notarization.
- Release-workflow mappings exist for macOS ARM64, Linux x64, Windows x64, and Windows ARM64, but only macOS ARM64 receives installed-runtime verification in ROU-068.
- The Node agent runtime mirrors existing UI/Rust rules; deeper shared-core extraction can reduce drift later.
- MCP client configuration differs by IDE, so the settings snippets are starting points.
- Audit records are stored in the bundle root and should be reviewed before publishing a bundle if that metadata is sensitive.
- Audit records before 0.1.21 cannot identify the actor and deliberately report that identity as unavailable; filesystem writes outside governed surfaces remain absent from the stream.
- Impact is computed from the current bundle graph; it is not a historical dependency snapshot.
