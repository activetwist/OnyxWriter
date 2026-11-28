# Agent Access Core

ROU-057 adds governed local agent access to Onyx Writer bundles through two surfaces:

- `onyx` CLI for shell-first agents, humans, scripts, and CI.
- `onyx-mcp` stdio sidecar for MCP-capable agent IDEs.

Both surfaces must route through the same bundle rules. They are not raw filesystem access wrappers.

## Ownership Boundary

| Capability | Canonical owner |
| --- | --- |
| Bundle root/path safety | `src/lib/onyx-core/nodeRuntime.mjs` for CLI/MCP; `src-tauri/src/okf_fs.rs` remains the desktop disk boundary |
| Workspace tree shape | `src/lib/workspace/tree.ts` in UI, mirrored by `nodeRuntime.mjs` for Node-side tools |
| OKF validation | `src/lib/okf/*` in UI, mirrored by `nodeRuntime.mjs` for Node-side tools |
| Reserved files | `index.md` and `log.md` are system files; concept mutation tools reject them |
| Deterministic indexes | Managed regions bounded by `onyxwriter:index` comments |
| Link repair | Markdown links are repaired after governed move/rename operations |
| Assets | Image assets are constrained to supported image extensions and bundle-local paths |
| Write preconditions | CLI/MCP document updates accept hash/mtime preconditions and return conflicts instead of silent overwrites |
| Audit | CLI/MCP writes append metadata-only records to `.onyx-agent-audit.jsonl` |
| Change navigation | `src/lib/onyx-core/changeNavigation.mjs` owns audit cursors, maintenance classification, current-graph impact joins, and the single relation-name mapping |

## Runtime Shape

```mermaid
flowchart TD
  UI[Onyx Writer UI] --> Tauri[Tauri filesystem bridge]
  CLI[onyx CLI] --> Core[Governed Onyx Node runtime]
  MCP[onyx-mcp stdio] --> Core
  Core --> Bundle[OKF bundle files]
  Tauri --> Bundle
```

The desktop app remains lightweight. No localhost HTTP server, background daemon, or remote listener is introduced in this milestone.

## Change Navigation Flow

```mermaid
flowchart LR
  Consumer[Session-driven consumer] -->|ISO or saved cursor| Query[Shared change navigation]
  Audit[Append-only agent audit] --> Query
  Graph[Current bundle graph] --> Impact[Impact join]
  Query --> Changes[Ordered recorded changes]
  Query -->|changed paths| Impact
  Impact --> Result[Current inbound documents]
  Changes --> Cursor[Opaque next cursor]
  Result --> Cursor
  Cursor -->|consumer retains| Consumer
```

`changesSince` reads complete JSONL records directly; it never reconstructs mutations from current documents. Its cursor binds an exact complete-record byte position to the real bundle root and the audit prefix at that position. This avoids timestamp collisions, detects replacement or truncation, and leaves an incomplete trailing append for the next drain.

`impactSince` joins those recorded paths to the graph as it exists when queried. Moves consider both origin and target, folder changes match path-segment descendants, and surviving references to deleted paths arrive through broken-link edges. The result is deliberately not a historical graph reconstruction.

The immutable relation mapping in `changeNavigation.mjs` is the sole translation from graph edge kinds to agent-facing relation names. Current `link` and `broken-link` edges map to `references`; structural `contains` edges are not document dependencies. Future PROD-8 relations extend this mapping rather than rewriting the join.

Audit `caller` is exposed as the recorded actor surface with `actorSource: audit.caller`. It is not an inferred OKF author identity. Completeness means every complete record present in the agent audit; desktop/manual writes and unrecorded secondary rewrites remain outside that authority.

## Drift Risks

The current desktop UI uses Rust commands for disk access and TypeScript helpers for validation, indexes, and link repair. The CLI/MCP side uses a Node runtime mirror so it can run outside the browser/Tauri process. That creates a drift risk.

Mitigation:

- Keep CLI/MCP behavior covered by regression tests.
- Keep the agent runtime conservative and close to existing rules.
- Treat future deeper extraction into a shared Rust/TypeScript package as an optimization, not a prerequisite for this first agent-access slice.

## Authorized Mutation Surface

The agent-access layer supports:

- bundle info/tree/validation,
- document create/read/update/move/rename/delete,
- asset import/read,
- deterministic index refresh,
- link checking,
- graph export.

It does not expose:

- arbitrary filesystem writes,
- out-of-bundle path access,
- localhost HTTP MCP,
- remote sync,
- encryption,
- account or hosted storage behavior.
