# Onyx MCP

`onyx-mcp` is the local MCP stdio sidecar for Onyx Writer bundles.

It is designed for agent IDEs that support MCP. The sidecar is launched by the agent client and communicates over stdio only. It does not open a localhost port, run as a background server, or expose raw filesystem writes.

MCP initialize reports application version `0.1.22` and `capabilities.okf` with reads `0.1`/`0.2`/`0.3`, authors `0.3`, unknown-frontmatter preservation, and explicit-actor requirements. `onyx.bundle.info` separately identifies the configured bundle declaration.

## Example Configuration

```json
{
  "mcpServers": {
    "onyxwriter": {
      "command": "onyx-mcp",
      "args": ["--root", "/absolute/path/to/.plandocs"]
    }
  }
}
```

During local development from this repository, use:

```json
{
  "mcpServers": {
    "onyxwriter": {
      "command": "npm",
      "args": ["run", "onyx:mcp", "--", "--root", "/absolute/path/to/.plandocs"]
    }
  }
}
```

## Resources

The sidecar exposes bundle context as MCP resources:

- `onyx://bundle/info`
- `onyx://bundle/tree`
- `onyx://bundle/validation`
- `onyx://bundle/graph`
- `onyx://document/{path}` for Markdown documents
- `onyx://asset/{path}` for bundle image assets

The `onyx://document/{path}` resource remains raw Markdown text. Use the `onyx.document.read` tool when structured frontmatter is needed.

## Tools

The sidecar exposes governed tools:

- `onyx.bundle.info`
- `onyx.bundle.validate`
- `onyx.bundle.tree`
- `onyx.document.read`
- `onyx.document.create`
- `onyx.document.update`
- `onyx.document.move`
- `onyx.document.rename`
- `onyx.document.delete`
- `onyx.asset.import`
- `onyx.index.refresh`
- `onyx.links.check`
- `onyx.graph.export`
- `onyx.changes`
- `onyx.impact`

Tool inputs are schema-bound and bundle-relative unless a source asset path is explicitly requested. Mutating tools reject unsafe paths, reserved concept-file misuse, and stale writes where preconditions are supplied.

Every mutating schema requires `actor`: create, update, move, rename, delete, asset import, and index refresh. Create/update additionally expose resource, tags, generated, verified, sources, usage window, status, and stale-after fields. A v0.2 document write refreshes generated provenance; 0.1 and undeclared bundles are not upgraded implicitly. Migration apply is deliberately absent from MCP because migration requires an operator-reviewed dry-run and exact plan-hash confirmation.

`onyx.document.read` returns raw contents and concurrency fields together with parsed, unnormalized `frontmatter`. Missing frontmatter is `{}`; malformed, unterminated, or non-mapping frontmatter is `null` with a typed `frontmatterError`, without hiding the raw document.

For `onyx.document.update`, existing `resource`, `tags`, `verified`, `sources`, `usage_window`, `status`, and `stale_after` survive when incoming full-document frontmatter omits them. Incoming values then explicit metadata arguments take precedence, and `generated` is always refreshed. The update schema accepts `unset` as a unique array containing those seven canonical names. Unknown, duplicate, `generated`, or supplied-and-cleared fields fail with `metadata_invalid` before mutation.

Actor identities use `human:<name>`, `process:<name>`, or `<tool>/<version>` with no surrounding whitespace. A missing or empty actor returns `error.data.code: "actor_required"`; a supplied malformed actor returns `error.data.code: "actor_invalid"`, and `error.data.actor` contains the exact rejected input. Clients should branch on that typed data rather than parsing human-readable message text.

## Change Navigation Tools

`onyx.changes` and `onyx.impact` each require one string argument, `since`. Supply an ISO datetime for a first drain, then retain and reuse the returned opaque `nextCursor` in that consumer's own state. No bundle-owned cursor registry, notification, subscription, watcher, or webhook is created.

`onyx.changes` returns the same `{ ok, since, changes, counts, nextCursor }` object as CLI `onyx changes --json`. It reads complete audit records directly, keeps append order, includes successful moves and deletes, and classifies `index.refresh` as maintenance. Failure rows advance the cursor but are excluded from successful changes/counts. New records expose validated `actor` with `actorSource: "audit.actor"`; legacy rows expose `actor: null` and `actorSource: "legacy-unavailable"` rather than copying caller.

`onyx.impact` returns the same object as CLI `onyx impact --json`, adding current inbound `references` edges and `impactMode: "current-graph"`. Deleted paths can have surviving broken-link impact; moved/folder paths consider target and descendant paths. System indexes remain visible with `sourceKind: "system"`. Historical graph state is not reconstructed.

Cursors are exact stream positions rather than timestamps. Invalid, cross-bundle, replaced, or truncated cursors fail with typed errors instead of restarting. A partial trailing audit append remains unconsumed until complete. These semantics live in the shared core, so CLI cursors interoperate with MCP and vice versa.

## Security Model

`onyx-mcp` is local-only. The agent client launches it with an explicit `--root` bundle path or `ONYX_BUNDLE_ROOT`. It should be configured per bundle or per trusted project.

The sidecar does not:

- listen on HTTP,
- expose a network port,
- write outside the configured bundle root,
- decrypt remote encrypted bundles,
- sync remote storage,
- send document contents anywhere by itself.

## Audit Log

Mutating MCP calls append required metadata-only records to `.onyx-agent-audit.jsonl` in the bundle root. Records preserve `caller: "mcp"` separately from the supplied actor. Valid-actor refusals append typed, sanitized error records; successful explicit clears add sorted `removedFields`. Audit persistence failure returns a typed MCP error and never a successful result. Historical records remain unchanged, and audit records do not include document contents.
