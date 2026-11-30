# StepDoc 0.2.6 — offline release handoff

Day 7 packages the approved seven-day delivery. This is the offline extension/browser-client release, qualified with local smoke tests only. The complete v2 handoff and milestone acceptance checklists remain in progress.

## Deliverables

- `stepdoc-offline.zip`: the complete ready-to-use client kit, containing all three compiled extension ZIPs, the optional compiled browser app, instructions, format/AI documentation, licenses and an internal manifest/checksum list.
- `stepdoc-chrome.zip`, `stepdoc-edge.zip`, `stepdoc-firefox.zip`: individual compiled, unsigned extensions.
- `stepdoc-browser.zip`: compiled Vite SPA with a dependency-free, loopback-only Node static server. No package install/build is required after extraction. Node 22.12+ or another static web server is needed only for this optional browser-app path.
- `release.json`, `extensions.json`, `SHA256SUMS.txt`: version, source fingerprints, compiled-artifact sizes and SHA-256 checksums.
- `smoke-results.json`: current local smoke receipt bound to the exact outer-kit checksum. Building a kit does not imply a passed smoke run.

The client release includes capture/review/local save, an editor and library, redaction, native printable PDF, embedded HTML, Markdown, DOCX, portable `.stepdoc` and workspace backups, JSON/Playwright/SKILL exports, and documentation-site ZIPs. No Internet/backend is required for the extension's local capture/editor/export flow. The optional browser app uses a local/static host for its files; it has no service worker and does not promise a serverless offline reload.

Days 1–4 delivered Cloudflare and Node storage, sign-in, pairing and capture ingestion; existing PHP foundations remain available. Day 5 added owner-configured, reviewed AI cleanup with encrypted private provider settings and local mock coverage. Day 6 added downloadable human/agent documentation sites. These backends remain source-based optional targets with their existing setup instructions, not provisioned services or turnkey server binaries in this client kit.

## Prioritized single-user release

Owner direction, 30 Nov 2026: finish the highest-value essentials within three hours combined. Deliver basic collection assignment/removal and content version recovery, then refresh every deployment archive. All existing offline capture/edit/redaction/export/backup features remain part of the delivery. Other full-handoff features are deferred; this is not a claim that every v2 milestone is complete.

- Set a guide's collection in Guide details. Names are normalized for consistent grouping; clearing membership removes an empty group from the derived collection list. Manage collection renames/combines groups or ungroups their members through ordinary version-checked saves. Partial progress is kept and retry reads the remaining members; concurrent edits are not overwritten. The operation is bounded to 500 guides. New guides inherit the currently selected collection. Standalone empty collections, reordering and collection access controls remain outside this release.
- Guide details offers Duplicate guide: a new identity, private draft, independent client-redacted image files, reset publication/replay state and retained collection membership. It does not copy saved history. Original content stays intact. Archive guide / Restore draft keeps the same record/history; archived guides are discoverable in the sidebar and excluded from collection/library site exports. Previously downloaded sites remain independent copies.
- History Restore recovers text/details and step order through the ordinary optimistic save. Current images, annotations/crop/click and redactions stay with their existing steps; recovered deleted steps have no screenshots. Restore creates a private draft, resets replay verification and preserves saved history. It can be undone. In-flight local edits and concurrent server saves are guarded.
- Library Select guides supports up to 50 explicit guide IDs, collection assignment/removal, archive/private restore selected-only workspace backups, and a selected documentation-site ZIP. Selection/action/collection draft are URL-backed. Metadata saves read each current guide and use CAS; partial progress is retained, matching records are skipped on retry, and cancellation stops further work. Selected backups use the existing client-redacted portable pipeline and reread the selected snapshots before download; 256 MB remains the archive bound. Selected documentation sites reuse the existing client flattening/redaction gate, exclude archived guides and recheck sources after building; title and optional canonical directory URL are URL-backed. They do not alter collections or deploy anything.
- Conflict Save a separate copy uses the same client-redacted private-copy pipeline: pending masks are applied before the first new-owner upload, and a newer source version is kept.
- Import defaults are private drafts with reset verification. JSON has no image payload, so imported records discard screenshot keys instead of borrowing another guide's images. Workspace restore previews guide/step/image counts and titles before confirmation, then reports confirmed copies; existing records remain untouched. A reply loss can leave an uncertain result, so failures direct the user to check the library before retrying.
- Duplicate step preserves instruction/variable references and exact current image layers. Unchanged protected images can be reused within the same guide, including rendered-only sources; later edits materialize separate client-redacted pixels. The existing native Undo/Redo controls and keyboard shortcuts also reverse step duplication. Restore shows a text-only saved-content preview with retry and Show all; historical pixels are never loaded by the preview.
- Local Storage settings report/request persistent browser storage. A browser decides whether protection is granted; explicit clearing/removal still removes data, so backups remain necessary. Transfer/download controls cover browser, PHP, Cloudflare and Node; no account is provisioned or deployed.
- The optional browser ZIP adds Windows and POSIX launchers, explicit open/no-open flags, a fixed default origin and an entry-file startup check. Node 22.12+ remains a prerequisite. Browser opening is smoke-checked through an injected local opener; Windows launcher help/path handling is native, while macOS/Linux opener integration remains owner-later.
- No data schema, storage endpoint or server image-processing path changes. Existing users need no data migration for these client features.

## Smoke qualification

`pnpm release:build` freshly compiles the SPA and all three extensions, validates extension provenance and rejects source changes while packaging. No private runtime directory/configuration is collected. ZIP entries and source inputs are bounded to the compiled client and explicit release documents. The release has separate normalized runtime and packaging source fingerprints, so changes to either invalidate its integrity check.

`pnpm release:check` reproduces the expected client kit from the current compiled outputs and compares its bytes, checksums and metadata. It is an integrity check, not a test-pass claim. `pnpm release:smoke` checks that kit, runs the delivered-Chrome capture/save smoke, existing backend-free document/site/PDF/backup smoke, and the packaged browser-app startup/deep-link/site-export smoke. It writes an explicit pending/running/passed/failed receipt for the exact kit checksum; failed steps do not become a qualified release.

For 0.2.6, run `node scripts/release/smoke-essentials.mjs` after the release build. It records `scope: essential-features-only` against the exact kit: integrity, a delivered-Chrome capture/Start-retry check, recovery/text preview/history-JSON, collection rename/ungroup/inheritance, guide/step duplication, Undo/Redo, bulk archive/restore, selected backup and confirmed private workspace import flows on the compiled extension and compiled browser app, then integrity again. Focused source smoke additionally covers batch conflicts/cancellation, independent masked image edits and rendered-only step copying, import defaults, mocked storage-persistence grant/decline, and real PHP private archive/recovery. The PHP case reproduced and fixed a client publication-metadata write-guard failure without changing any server contract. Broad export/PDF, backend and browser matrices are explicitly skipped under the owner's testing preference. The existing `pnpm release:smoke` remains available for the larger Day 7 smoke scope; it is not required for this prioritized release.

These commands use local fixtures and actual extracted client archives. No whole `pnpm verify`, broad capture/a11y matrix, live provider call or account access is part of Day 7. Historical backend checks remain recorded in PROGRESS_V2.md; they are not relabelled as new Day 7 results. Firefox is compiled and its archive is inspected; Chrome supplies the native loaded-extension smoke. Owner testing covers the broader browser/device/provider combinations.

## Known limits and follow-up

- Unsigned Chrome/Edge unpacked installation and Firefox temporary loading; store publication/signing and Safari remain separate.
- PDF uses native Print / Save as PDF. Replay specs require local Playwright and runtime environment variables; manual/incomplete steps stop explicitly. Exporting never executes replay or invents verification.
- Browser/profile/extension-origin storage is private and local. Backup before clearing data, changing origins/folders or uninstalling. Credentials, trash and history are not in a workspace backup. Documentation sites are read-only copies.
- Documentation-site download limits: 100 guides, 1,002 entries, 8 MiB source metadata and 256 MiB archive data. Open redactions and unapplied policy masks block it. Canonical links/sitemap need an explicit final public directory URL.
- Optional AI needs a configured backend and provider; off by default, text-only, explicit request and reviewed selection. No agent access to the owner's billed accounts is authorized.
- The optional Node v1 copy tool is delivered; remaining server API/operational parity, collaboration/member-management screens, full published public-link handling, automatic GitHub publication, MCP/WebMCP and the replay CLI remain open. Backend data cleanup/retention and large-capture transport observations remain in the progress backlog.
- Already-private publication metadata is preserved exactly for hosted archive/recovery. Active hosted public-link changes still require the dedicated publishing controls in the deferred backlog.
- No GitHub Actions, PR, GitHub release, deployment, repository-settings change or new milestone-completion tag is created by this delivery.

## Rebuild

From a source checkout with the pinned pnpm and dependencies installed:

```text
pnpm release:build
node scripts/release/smoke-essentials.mjs
pnpm release:check
```

Outputs are copied to `dist/` and `site/downloads/`. Install instructions are in `scripts/release/START_HERE.md` and inside each client kit. Preserve the original font/software license files when redistributing.
