# Desktop Packaging

Onyx Writer uses Tauri as the desktop shell and keeps the browser build available for MAMP review.

## Commands

```sh
npm run tauri:check
npm run tauri:build:local
```

`npm run tauri:check` runs a Rust compile check against `src-tauri/Cargo.toml`. `npm run tauri:build:local` compiles and verifies the standalone agent sidecars, runs the production web build, and creates the active platform bundles with updater artifacts disabled by `src-tauri/tauri.local.conf.json`.

The base `npm run tauri:build` path retains updater-artifact creation for the separately authorized signed-release workflow. It requires the release signing environment and is not the local development default. Locally produced applications are unsigned or ad-hoc signed, are not notarized, and must never be uploaded as public release or updater assets.

## Bundled Agent Sidecars

The desktop application bundles `onyx` and `onyx-mcp` through Tauri `bundle.externalBin`. Both are standalone executables and do not require Node.js or a source checkout after installation.

In 0.1.17 the bundled CLI also provides the desktop's explicit OKF migration engine. The desktop passes a reviewed plan to that exact bundled executable; it does not depend on a globally installed command or Node runtime.

The local 0.1.21 line kept that packaging boundary and added actor-accurate, failure-aware audit records to the 0.1.20 shared change/impact surface. The local 0.1.22 line adds OKF v0.3 support with the same boundary. Both bundled sidecars report 0.1.22 and expose identical caller/actor, cursor, refusal, and standard-directory mutation semantics; the MCP document resource remains raw Markdown text.

```sh
npm run agent:build
npm run agent:verify
```

The build script accepts only the active release targets: macOS ARM64, Linux x64, Windows x64, and Windows ARM64. It emits Tauri's target-triple-suffixed build inputs under `src-tauri/binaries/`; those generated executables are ignored by Git. Missing, partial, wrong-architecture, non-executable, or stale-version artifacts fail verification before packaging.

The release workflow installs the compiler pinned by `package-lock.json`, explicitly builds the matrix target, verifies the executable header, and performs host runtime checks before Tauri packaging. macOS Intel is not an active release target.

## Naming and Icons

- Product name: `Onyx Writer`
- Window title: `Onyx Writer`
- Default window: `1280x860`
- Minimum window: `960x680`
- Bundle identifier: `app.onyxwriter.desktop`
- Icon source: `src/assets/brand/onyxwriter-logo.png`
- Generated Tauri icons: `src-tauri/icons/`

The generated icon set includes PNG, ICNS, ICO, Windows Store logo, iOS, and Android variants. Mobile targets are not part of the current release scope.

## Storage Boundary

Bundles are user-selected folders. OKF Markdown files, bundle-local images, reserved system files, and deterministic root and nested `index.md` content remain inside the bundle.

App settings are not bundle content. Imported JSONM systems and the active design-system id are stored under the Tauri app-data directory via `design_system_fs.rs`. Browser preview mode stores equivalent settings in `localStorage`.

## Signing and Notarization

Local macOS builds use the ad-hoc identity. Because the sidecars are nested executable code, they are signed before the outer application bundle and verified recursively after packaging. Ad-hoc signing is suitable only for local operation and may require explicit launch approval.

Public macOS distribution remains credential-gated: Developer ID Application signing, Hardened Runtime entitlements if the embedded runtime proves they are required, secure timestamps, notarization, and post-notarization verification must be handled by release operations once the Apple account and credentials are available. Windows signing is also outside the local-build milestone.
