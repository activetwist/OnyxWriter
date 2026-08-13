# Push Hygiene

Onyx Writer is developed with local planning and command-deck tooling that should not be published with the product source tree. The GitHub repository should contain the app, tests, public docs, package manifests, Tauri project files, and runtime assets intended to ship.

## Public File Set

Include:

- `src/`
- `src-tauri/`, except generated targets
- `public/`
- `docs/` public architecture and release notes
- `.github/` public issue and pull request templates
- `README.md`, `LICENSE`, `THIRD_PARTY_NOTICES.md`, `SUPPORT.md`, `SECURITY.md`, `CONTRIBUTING.md`
- `package.json`, `package-lock.json`, TypeScript/Vite/Vitest config

Exclude:

- `.amphion/` and Command Deck databases
- `.agent/`, `.agents/`, and `AGENTS.md`
- `.plandocs/`
- `.worktrees/`
- `.vscode/mcp.json`
- `ops/amphion.json`
- `node_modules/`
- `dist/`
- `src-tauri/target/`
- local `.env*`, credentials, logs, caches, and machine-specific files
- updater private keys, updater passwords, and local signing files such as `*.key`

## Why Not Push the Internal Checkout Directly

The internal development checkout has tracked planning/runtime files in prior commits and may contain unrelated operator changes. Deleting those files in a later commit does not remove them from Git history. Never push that checkout's local `main`, force-update the public branch, or use a dirty working tree as the release source.

The public repository's `origin/main` is the canonical publication base. Continue its history through a dedicated isolated worktree rooted at the current remote tip.

## Publication Workflow

1. Fetch `origin` normally and record the remote `main` object id.
2. Create a dedicated branch and worktree from `origin/main` under the ignored `.worktrees/` directory.
3. Reapply only the intended public changes. If private commits are the source, use `git cherry-pick --no-commit`, inspect the resulting tree, and create new commits with public-safe metadata.
4. Verify every introduced path and the complete tracked tree against the exclusion and secret scans below.
5. Run the full release-prep checks from that isolated worktree.
6. Confirm the candidate remains a descendant of the recorded remote tip, then push it as a fast-forward update to `origin/main` without force.
7. Fetch and inspect the remote branch, tag, release metadata, and release assets after publication.

## Continuing Development

Continue internal feature work in its own checkout, but treat each public release candidate as a discrete clean-room publication task based on `origin/main`. Planning tooling remains local and outside the published history.

## Release Signing Hygiene

The Tauri updater public key is safe to commit in `src-tauri/tauri.conf.json`. The private updater key is not.

Keep updater signing material in local secure storage and GitHub Actions secrets only:

```text
TAURI_SIGNING_PRIVATE_KEY
TAURI_SIGNING_PRIVATE_KEY_PASSWORD
```

Before pushing a release-prep change, verify that no private key material or local signer output is staged:

```sh
git diff --cached --name-only | rg '(\\.key$|\\.pem$|\\.p12$|\\.mobileprovision$)'
git diff --cached | rg 'TAURI_SIGNING_PRIVATE_KEY|BEGIN .*PRIVATE|untrusted comment: minisign secret key'
```

Both commands should produce no output.

## Verification Checklist

Before each publication push:

```sh
npm ci
npm run typecheck
npm run test
npm run build
npm run tauri:check
npm run agent:build
npm run agent:verify
npm run license:check
npm audit --audit-level=high
```

Then inspect the sanitized export:

```sh
git ls-files | rg '(^\\.amphion/|^\\.agent/|^\\.agents/|^AGENTS\\.md$|^\\.plandocs/|^\\.vscode/mcp\\.json$|^ops/amphion\\.json$|^dist/|^node_modules/|^src-tauri/target/)'
```

The command should produce no output.

Also inspect newly introduced commit metadata and paths before pushing:

```sh
git log --format='%H %an <%ae>' ORIGIN_MAIN..HEAD
git diff --name-only ORIGIN_MAIN..HEAD
git grep -nE '(BEGIN .*PRIVATE|TAURI_SIGNING_PRIVATE_KEY|/Users/[^/]+|C:\\Users\\[^\\]+)'
```

Review every match; documentation-safe examples such as `/Users/example` are acceptable, but real operator names, private hostnames, internal addresses, credentials, and signing material are not.
