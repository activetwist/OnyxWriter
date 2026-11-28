# OKF v0.3 Support

ROU-078 moves Onyx Writer 0.1.22 to reading OKF 0.1, 0.2, and 0.3 and authoring 0.3. It never silently upgrades an existing bundle. The target is upstream `open-knowledge-format/open-knowledge-format` SPEC.md at commit `527e81af`; the earlier `GoogleCloudPlatform` repository is deprecated at v0.2. The desktop app, the standalone CLI, and the MCP sidecar share one contract. The desktop TypeScript runtime and the Node core implement it separately, and parity tests keep the two identical.

## Strict reading

This estate runs OKF more strictly than the spec requires. Two standing rulings from Stanton govern it:

- **The validator is gospel.** When a corpus and the Onyx validator disagree, the corpus changes.
- **MAY reads WILL.** Where the spec grants latitude, Onyx keeps the stricter check. Relaxing a check is a decision Stanton makes; it is never justified as conformance.

Where v0.3 *tightens* a rule, Onyx adopts it. Where v0.3 is *more permissive* than Onyx, Onyx keeps its stricter behavior. The table lists every such clause, with what Onyx does today.

| v0.3 clause | v0.3 allows | Onyx 0.1.22 behavior |
| :---- | :---- | :---- |
| §5.4 unknown `status` | keep the value and MAY warn | error `frontmatter.status.shape` (ruled) |
| §7 other actor schemes, including `team:` | consumers MUST accept them | error `frontmatter.generated.by.required` / `frontmatter.verified.by.required` |
| §11.2 one item for a list field | accept a bare `sources` mapping | error `frontmatter.sources.shape` |
| §11.2 null, empty, or `[]` same as absent | treat it as absent | error for `status:`, `stale_after:`, `verified: []` |
| §5 date-time timestamps | `stale_after`, `last_modified`, `usage_window` may be date-times | error: these must be `YYYY-MM-DD` |
| §5 date-only `generated.at` / `verified[].at` | accepted (start of day UTC) | error: an ISO date-time with offset is required |
| §3.2 file without frontmatter or `type` | not a concept; SHOULD warn | error `frontmatter.missing` / `frontmatter.type.required` |
| §3.2 rule 4 dot-prefixed paths | not part of the bundle | still validated; never written or indexed by Onyx |
| §11.2 missing REQUIRED key in a family entry | ignore the entry and SHOULD warn | error |
| §6.2 v0.2 root fallback for bare path fields | MAY resolve from the root | not applied; `onyx migrate` roots such values instead |

## Version resolution and authoring

```mermaid
flowchart TD
  Index[Root index.md] --> Declared{okf_version}
  Declared -- "0.1" --> Legacy[Read; write without synthesized provenance]
  Declared -- none --> Legacy
  Declared -- "0.2" --> Governed[Read; governed authoring]
  Declared -- "0.3" --> Governed
  Declared -- other --> Unknown[Best-effort read with warning]
  Unknown --> Refuse[Concept write refused: version_unsupported, audited]
  Governed --> Stamp[Stamp generated, preserve managed frontmatter, validate unset]
  Missing[No root index yet] --> Author[Author at OKF_AUTHOR_VERSION 0.3]
```

The versions are defined once per runtime:

- `src/lib/okf/capabilities.ts` (desktop);
- `src/lib/onyx-core/nodeRuntime.mjs` (Node core);
- `src-tauri/src/okf_fs.rs` (Rust).

A parity test asserts the desktop and core definitions are identical.

## Link resolution

```mermaid
flowchart LR
  Body[Markdown body] --> Scan[Scanner: blocks, then inline]
  Scan --> Skip[Skip fenced/indented code, code spans, images, escapes, footnotes]
  Scan --> Forms[Inline, angle, titled, full/collapsed/shortcut reference]
  Scan --> Wiki["[[...]] outside code: warning link.wikilink, no edge"]
  Forms --> Decode[Decode backslash escapes and percent-encoding]
  Decode --> Kind{Target}
  Kind -- URI scheme or // --> External
  Kind -- leading / --> Root[Resolve from bundle root]
  Kind -- other --> Relative[Resolve from the file's directory]
  Relative -- escapes root --> External
  Root --> Internal[Internal link / graph edge]
  Relative --> Internal
```

A link never makes a whole-bundle check fail with an error. Move and rename repair rewrites only the destinations the scanner finds: inline targets and reference definitions, never code. It preserves the form of each one: root-relative stays root-relative, relative stays relative, and angle brackets stay.

## Path-field edges and lifecycle

These path fields create graph edges of kind `path-field` when they resolve to a concept in the bundle:

- `resource`
- `sources[].resource`
- `superseded_by`
- `computation`
- `executor.resource`
- `attester.resource`

They use the same resolution rules as links. Scope descriptors and URLs create no edge.

`superseded_by` must be one path (error `frontmatter.superseded_by.shape`), and it is meaningful only with `status: deprecated` (error `frontmatter.superseded_by.status`). A target that does not resolve is a warning.

## Index entries

A managed index entry is `* [title](target) - description`. The title is the concept's frontmatter `title`, falling back to the filename, and the description is its frontmatter `description`. A folder entry is `* [name](folder/index.md)`.

Onyx refreshes indexes only on Onyx writes, never on open. It never writes into, or lists, a dot-prefixed directory. Content outside the managed markers and the root-index frontmatter is preserved byte-for-byte.

## Migration 0.2 to 0.3

```mermaid
flowchart TD
  Plan[migrate plan] --> Version{Declared}
  Version -- "0.1" --> V02[0.1 to 0.2 step]
  Version -- "0.2" --> V03[0.2 to 0.3 step]
  Version -- other --> Stop[version_not_migratable]
  V03 --> Git{Git work tree?}
  Git -- dirty --> Dirty[git_dirty]
  Git -- clean or none --> Snapshot[Snapshot non-dot files plus audit log; record HEAD]
  Snapshot --> Transform[Root okf_version 0.3; root bare path fields; strip log.md frontmatter; list scalar tags]
  Transform --> Report[Report only: root title/description, deprecated without superseded_by, list superseded_by, date-times without offset, trust-tier loss]
  Report --> Apply[Apply: exact plan hash, unchanged sources and HEAD]
  Apply --> Recovery[Verified external recovery copy]
  Recovery --> Swap[Staged atomic writes]
  Swap --> Validate{0.3 validation ok?}
  Validate -- no --> Rollback[Roll back from recovery]
  Validate -- yes --> Done[Report, audit event, restore runbook]
```

A concept's own `okf_version` is never touched; the root `index.md` is the bundle's declaration (§8.1). The step creates no `log.md` when the bundle has none. It follows upstream's "From v0.2" recipe in `skills/okf-generate/references/migration.md` at `527e81af`.

## Deliberate deferrals

This release does not include:

- any change to the permissive clauses listed above;
- index ownership arbitration with external index generators;
- a stale-index diagnostic;
- an MCP read-only mode;
- Attested Computation execution;
- trust-tier or lifecycle rendering.
