# Onyx CLI

`onyx` is the shell interface for governed Onyx Writer bundle operations.

It is intended for humans, scripts, CI, and local agents that prefer CLI execution over MCP. It requires an explicit bundle root and uses the same local authoring rules as Onyx Writer: safe paths, reserved-file protection, OKF validation, link repair, and deterministic index refresh.

```text
Reads: OKF 0.1, 0.2
Authors: OKF 0.2
```

`onyx --version` prints the exact application version for machine checks. `onyx version --json` returns application version `0.1.19` plus the OKF capability object. `onyx bundle info --json` reports the active bundle as `0.1`, `0.2`, `undeclared`, or `unknown` separately from tool capabilities.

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

The clearable names are exactly `resource`, `tags`, `verified`, `sources`, `usage_window`, `status`, and `stale_after`. Unknown, duplicate, `generated`, or simultaneously supplied-and-cleared fields fail with `metadata_invalid` before any document or audit write.

Move a document and repair links/indexes:

```sh
npm run onyx -- doc move \
  --root .plandocs \
  --from briefs/new-brief.md \
  --to archive/new-brief.md \
  --json
```

Refresh deterministic indexes:

```sh
npm run onyx -- index refresh --root .plandocs --json
```

Export graph data:

```sh
npm run onyx -- graph export --root .plandocs --json
```

## Exit Codes

- `0`: success.
- `1`: general error.
- `3`: stale-write conflict.
- `64`: command usage error.
- `65`: unsafe path or reserved-file operation.

## OKF v0.2 Metadata

Create/update accept `--actor`, `--resource`, `--tags-json`, `--verified-json`, `--sources-json`, `--usage-window-json`, `--status`, and `--stale-after`. When a bundle declares 0.2, an explicit valid actor is required and `generated.at` is refreshed. These options do not silently upgrade a 0.1 or undeclared bundle.

Valid actors use `human:<name>`, `process:<name>`, or `<tool>/<version>` with no surrounding whitespace. JSON errors use `actor_required` when the actor is absent or empty and `actor_invalid` when a supplied value does not match those forms. An `actor_invalid` payload includes the exact rejected value in `details.actor`; callers should branch on the typed code instead of parsing the message.

## Explicit Migration

Migration supports standard directory bundles only and is not an open/save side effect:

```sh
onyx migrate plan --root ./legacy --timestamp-mode leave --json > plan.json
onyx migrate apply --root ./legacy --plan-file plan.json --confirm --confirm-plan-hash PLAN_HASH --json
onyx migrate restore --recovery-dir ./legacy-migration-0.1-to-0.2 --target /tmp/legacy-restore-drill --confirm --json
```

The default `leave` mode preserves legacy timestamps. `authorship` and `review` require a `human:<id>` actor; per-document overrides are accepted through `--per-document-json`. Apply refuses a changed source or existing recovery path, verifies a complete external recovery copy before mutation, and writes a report plus restore runbook.

## Audit Log

Mutating commands append metadata-only records to `.onyx-agent-audit.jsonl` in the bundle root. Audit records include operation, path, result, and caller surface. Successful explicit clears add a sorted `removedFields` list. If that required clear audit cannot be written, the document is restored and the update fails. Audit records do not include document contents.
