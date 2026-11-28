# Onyx CLI

`onyx` is the shell interface for governed Onyx Writer bundle operations.

It is intended for humans, scripts, CI, and local agents that prefer CLI execution over MCP. It requires an explicit bundle root and uses the same local authoring rules as Onyx Writer: safe paths, reserved-file protection, OKF validation, link repair, and deterministic index refresh.

```text
Reads: OKF 0.1, 0.2
Authors: OKF 0.2
```

`onyx --version` prints the exact application version for machine checks. `onyx version --json` returns application version `0.1.21` plus the OKF capability object. `onyx bundle info --json` reports the active bundle as `0.1`, `0.2`, `undeclared`, or `unknown` separately from tool capabilities.

## Examples

```sh
npm run onyx -- bundle info --root .plandocs --json
npm run onyx -- bundle validate --root .plandocs --json
npm run onyx -- bundle tree --root .plandocs --json
```

Create a document:

```sh
npm run onyx -- doc create \
  --root .plandocs \
  --path briefs/new-brief.md \
  --type brief \
  --title "New Brief" \
  --actor human:your-id \
  --json
```

Read a document and capture its hash:

```sh
npm run onyx -- doc read --root .plandocs --path briefs/new-brief.md --json
```

The JSON read result includes raw `contents`, `hash`, and `mtimeMs` plus parsed, unnormalized `frontmatter`. A document without frontmatter returns `{}`. Malformed, unterminated, or non-mapping frontmatter returns `frontmatter: null` and a typed `frontmatterError` while retaining the raw fields for recovery.

Update with a stale-write precondition:

```sh
npm run onyx -- doc update \
  --root .plandocs \
  --path briefs/new-brief.md \
  --content-file /tmp/new-brief.md \
  --expected-hash SHA256_FROM_READ \
  --actor process:your-updater \
  --json
```

For OKF v0.2 standard-directory bundles, update preserves existing `resource`, `tags`, `verified`, `sources`, `usage_window`, `status`, and `stale_after` when a supplied full document omits them. Incoming frontmatter overrides preserved values, explicit metadata flags override incoming values, and `generated` is always refreshed from the current actor and timestamp.

Clear managed values explicitly by repeating `--unset`:

```sh
onyx doc update \
  --root .plandocs \
  --path briefs/new-brief.md \
  --content "# New Brief" \
  --actor process:your-updater \
  --unset tags \
  --unset stale_after \
  --json
```

The clearable names are exactly `resource`, `tags`, `verified`, `sources`, `usage_window`, `status`, and `stale_after`. Unknown, duplicate, `generated`, or simultaneously supplied-and-cleared fields fail with `metadata_invalid` before document mutation and append a sanitized refusal record once actor validation succeeds.

Move a document and repair links/indexes:

```sh
npm run onyx -- doc move \
  --root .plandocs \
  --from briefs/new-brief.md \
  --to archive/new-brief.md \
  --actor process:your-mover \
  --json
```

Refresh deterministic indexes:

```sh
npm run onyx -- index refresh --root .plandocs --actor process:indexer --json
```

Export graph data:

```sh
npm run onyx -- graph export --root .plandocs --json
```

## Change Navigation

Drain recorded changes after an initial ISO datetime:

```sh
onyx changes --root .plandocs --since 2026-08-19T00:00:00Z --json
```

The result is `{ ok, since, changes, counts, nextCursor }`. Changes remain in audit append order, newest last. New entries include transport `caller`, validated `actor` with `actorSource: "audit.actor"`, `operation`, `path`, optional `targetPath`, and `classification`. Historical entries are not rewritten and return `actor: null` with `actorSource: "legacy-unavailable"`; caller is never used as a guessed identity.

`index.refresh` is classified as `maintenance`; other recorded operations are `substantive`. Maintenance records remain in `changes` and advance the cursor, while `counts` makes the noise separable. Completeness is bounded to complete entries present in `.onyx-agent-audit.jsonl`—the query never scans documents to infer deleted or moved history.

Keep `nextCursor` in each consumer's own state and use it for the next drain:

```sh
onyx changes --root .plandocs --since 'onyx-change-v1.…' --json
```

The cursor is opaque and exact. Do not decode or synthesize it. An ISO value is a strict chronological `after` filter for the first drain; a cursor is the lossless continuation mechanism when audit timestamps collide.

Join the same changes to current inbound links:

```sh
onyx impact --root .plandocs --since 'onyx-change-v1.…' --json
```

Impact retains the change-feed fields and adds `inbound` per change plus `impactMode: "current-graph"`. It includes current normal and broken links, matches both move origin/target paths and folder descendants, and labels system `index.md` sources separately. It reports what points at the changed paths now, not what pointed at them historically.

Both queries are read-only. They do not append an audit event, persist cursors, refresh indexes, open a watcher, or alter validation.

## Exit Codes

- `0`: success.
- `1`: general error.
- `3`: stale-write conflict.
- `64`: command usage error.
- `65`: unsafe path or reserved-file operation.

## OKF v0.2 Metadata

Every governed mutator requires `--actor`: create, update, move, rename, delete, index refresh, asset import, and migration plan/apply. Create/update also accept `--resource`, `--tags-json`, `--verified-json`, `--sources-json`, `--usage-window-json`, `--status`, and `--stale-after`. When a bundle declares 0.2, `generated.at` is refreshed. These options do not silently upgrade a 0.1 or undeclared bundle.

Valid actors use `human:<name>`, `process:<name>`, or `<tool>/<version>` with no surrounding whitespace. JSON errors use `actor_required` when the actor is absent or empty and `actor_invalid` when a supplied value does not match those forms. An `actor_invalid` payload includes the exact rejected value in `details.actor`; callers should branch on the typed code instead of parsing the message.

## Explicit Migration

Migration supports standard directory bundles only and is not an open/save side effect:

```sh
onyx migrate plan --root ./legacy --timestamp-mode leave --actor human:operator --json > plan.json
onyx migrate apply --root ./legacy --plan-file plan.json --actor human:operator --confirm --confirm-plan-hash PLAN_HASH --json
onyx migrate restore --recovery-dir ./legacy-migration-0.1-to-0.2 --target /tmp/legacy-restore-drill --confirm --json
```

The default `leave` mode preserves legacy timestamps. `authorship` and `review` require a `human:<id>` actor; per-document overrides are accepted through `--per-document-json`. Apply refuses a changed source or existing recovery path, verifies a complete external recovery copy before mutation, and writes a report plus restore runbook.

## Audit Log

Mutating commands append metadata-only records to `.onyx-agent-audit.jsonl` in the bundle root. New records include transport `caller`, validated `actor`, operation, path, and `result`. Refusals after actor validation append `result: error`, a typed code, and sanitized reason. Successful explicit clears add sorted `removedFields`. The audit destination is preflighted and every append is required; an unaudited mutation is never reported as success. Audit records do not include document contents. Pre-0.1.21 records are not migrated because their actor cannot be recovered.
