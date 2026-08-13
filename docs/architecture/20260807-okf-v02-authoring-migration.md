# OKF v0.2 Authoring and Migration

ROU-069 advances Onyx Writer 0.1.17 from an OKF v0.1-only consumer into a dual-version reader and a deliberately v0.2-only author. The desktop app, standalone CLI, and MCP sidecar use the same capability contract: read declared v0.1, declared v0.2, and undeclared bundles; author only v0.2; never silently upgrade an existing legacy bundle.

## Capability Boundary

```mermaid
flowchart LR
  V01[Declared OKF v0.1] --> Read[Read and validate]
  V02[Declared OKF v0.2] --> Read
  UD[Undeclared bundle] --> Read
  Read --> Desktop[Desktop app]
  Read --> CLI[Standalone CLI]
  Read --> MCP[MCP sidecar]
  Desktop --> Author[OKF v0.2 authoring]
  CLI --> Author
  MCP --> Author
  Author --> Actor{Explicit actor valid?}
  Actor -- no --> Reject[Reject provenance-bearing write]
  Actor -- yes --> Stamp[Stamp generated.by and generated.at]
  Stamp --> Preserve[Preserve untouched unknown frontmatter text]
  Preserve --> Disk[Governed bundle write]
```

The conformance validator treats link health as an operational concern, not an OKF-format failure. It reports malformed known fields, preserves unknown fields, accepts legacy `timestamp`, warns when `generated` is missing `at`, and normalizes bare `verified` values without inventing provenance.

## Actor Identity

```mermaid
sequenceDiagram
  participant Operator
  participant Surface as Desktop / CLI / MCP
  participant Authoring
  participant Bundle
  Operator->>Surface: supply human or process identity
  Surface->>Authoring: request meaningful v0.2 write
  Authoring->>Authoring: validate explicit actor
  alt actor missing or invalid
    Authoring-->>Surface: typed refusal
  else actor valid and bundle declares 0.2
    Authoring->>Bundle: write content and generated stamp
    Bundle-->>Surface: governed result
  else bundle is v0.1 or undeclared
    Authoring-->>Surface: preserve legacy version; no synthesized stamp
  end
```

Actor identity is supplied by the operator or calling process. Onyx Writer does not derive an identity from a machine name, login, file metadata, legacy `timestamp`, or `Citations` text.

## Recoverable Migration

```mermaid
flowchart TD
  Legacy[Standard OKF v0.1 directory] --> Scan[Read-only scan]
  Scan --> Plan[Deterministic plan and plan hash]
  Plan --> Dry[Dry-run report; zero writes]
  Plan --> Confirm{Explicit apply plus matching hash?}
  Confirm -- no --> Stop[No mutation]
  Confirm -- yes --> Recheck[Recheck source hashes]
  Recheck --> Backup[Complete external recovery copy]
  Backup --> Verify[Verify copied files and aggregate checksum]
  Verify --> Stage[Stage migrated bundle]
  Stage --> Validate[Validate OKF v0.2 output]
  Validate --> Swap[Atomic per-file replacement with rollback]
  Swap --> Audit[Migration report, newest-first log, restore instructions]
  Audit --> Drill[Restore drill in disposable directory]
```

Migration is never triggered by open, save, create, update, index refresh, protection, or MCP. The migrator supports standard directory bundles through an explicit desktop or CLI flow only. Existing encrypted or sealed bundles are excluded from this migration slice. The migrator preserves ambiguous citations, offers explicit timestamp handling choices, verifies a recovery copy before mutation, and refuses a stale plan or conflicting recovery destination.

## Deliberate Deferrals

This release does not implement Attested Computation, trust-tier or lifecycle rendering, drift watchers, Developer ID signing, notarization, public publication, updater publication, or automated migration. Protected/sealed authoring is limited to newly created v0.2 material; existing protected content is not upgraded implicitly.
