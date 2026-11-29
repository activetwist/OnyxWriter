# Changelog

All notable user-visible changes to Onyx Writer are recorded here. New release work must add a concise entry before publication.

## 0.1.22

- Read and author OKF v0.3 (declared 0.2 bundles keep their declaration and governed authoring); refuse provenance-less concept writes into unknown versions; parse links per OKF v0.3 §6 and CommonMark (no `../` abort, percent-encoding, reference links, code excluded, wikilink warning); add path-field graph edges and strict `superseded_by` checks; write `* [title](target) - description` index entries and never index dot directories; exit nonzero when `validate` or `links check` fails; add a recoverable 0.2-to-0.3 `onyx migrate` step.
- Update Tiptap to 3.35.1 and take in-range fixes for Vite, ProseMirror, Browserslist, and source-map-js, clearing all high-severity npm advisories.
- Publish 0.1.20 through 0.1.22 as the source-only `v0.1.22` prerelease; no application binary or updater artifact is published.

## 0.1.21

- Record validated actor identity separately from caller transport for every governed mutation, require durable success/failure audit records, and leave historical unattributed rows unchanged.

## 0.1.20

- Add replayable audit-backed `changes` queries and current inbound-link `impact` queries through identical CLI/MCP surfaces, with caller-owned exact cursors, maintenance classification, and a centralized relation mapping.

## 0.1.19

- Preserve non-managed frontmatter during standard-directory CLI and MCP updates, expose structured reads, and require an explicit audited operation to clear managed metadata.

## 0.1.18

- Distinguish invalid actor metadata from missing required actor metadata across agent-facing errors.

## 0.1.17

- Add OKF v0.2 authoring, validation, and opt-in standard-directory v0.1-to-v0.2 migration with recovery and rollback safeguards.

## 0.1.16

- Bundle standalone `onyx` CLI and `onyx-mcp` stdio sidecars with the desktop application and align version reporting across surfaces.

## 0.1.15

- Correct active-document metrics visibility in the editor toolbar.

## 0.1.14

- Add active-document inbound-link, outbound-link, word, and visible-character metrics.

## 0.1.13

- Add protected bundle document and folder create, read, update, move, and delete workflows after unlock.

## 0.1.12

- Add passphrase-gated protected bundle unlock, edit, save, copy, and recovery-oriented storage workflows.

## 0.1.11

- Correct public version reporting across packaged application surfaces.

## 0.1.10

- Add governed local agent access and experimental encrypted bundle storage foundations.

## 0.1.9

First public alpha. Changelog begins here.
