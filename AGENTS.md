# AGENTS.md — rules for coding agents in this repo

Read this before touching code. The build plan is `CODEX_HANDOFF_V2.md` (v2, current) on top of `CODEX_HANDOFF.md` (v1, shipped). Progress lives in `PROGRESS_V2.md`.

## Repo map (target v2 layout)

```
apps/
  app/          Static SPA (Vite + React + TS). The whole product UI: library, editor, settings, published viewer.
  extension/    Browser extension (WXT). Chrome/Edge side panel; Firefox/Safari popup + full-tab editor.
  web/          v1 Next.js + Supabase app → becomes the "node-postgres" server target (serves apps/app build + Storage API v1).
servers/
  php/          PHP 8.1+ front controller + SQLite. Ships as stepdoc-php.zip for shared hosting.
  worker/       Cloudflare Worker (Hono) + D1 + R2.
packages/
  schema/       guide@1 JSON Schema + zod + migrations (source of truth: docs/v2/guide.schema.json).
  core/         step text rules, redaction detectors, canvas flattening, exporters, locator ranking.
  storage/      StorageAdapter + IndexedDbAdapter, HttpAdapter, StaticAdapter.
  publish/      static site builder (guide.html/json/md, replay.spec.ts, SKILL.md, llms.txt, sitemap).
  mcp/          MCP server (stdio CLI + HTTP handler shared by every server target).
  ui/           React components mirroring Figma components (Button, Badge, StepRow, …).
tests/contract/ One HTTP suite run against every server target.
site/           Marketing site + docs (GitHub Pages).
docs/v2/        guide.schema.json, storage-api.openapi.yaml, design-tokens.json, RESEARCH.md
```

M9 removed `packages/shared`: its v1 payload contracts live only at
`@stepdoc/schema/legacy-v1`, and its text/selector helpers and regression tests live
in core. Keep the legacy contract until the v1 consumers reach v2 parity in M14.

## Commands

- `pnpm verify` — lint, typecheck, unit, e2e, builds. Must pass before every commit.
- `pnpm test:contract --target=php|worker|node` — Storage API contract suite.
- `pnpm test:a11y` — Playwright `toMatchAriaSnapshot` + axe on every route in the screen map.
- `pnpm --filter @stepdoc/extension build -b chrome|firefox`

## Git, pushing and CI (details in CODEX_HANDOFF_V2.md §0)

- Repo: **`tanzir71/stepdoc`**; remote `https://github.com/tanzir71/stepdoc.git`. The v2 setup renamed the repository; update any old reference you find.
- Work on **`main`** and commit/push directly there. **No pull requests**, per the owner's 2026-11-25 instruction, which supersedes the original `v2` branch rule. Never push to `master`, `gh-pages` or `ci/add-workflow`; never force-push or merge.
- Commit every completed unit (`feat(mN): …`); `git push origin main` at the end of every run; at each completed milestone tag `v2-mN` and `git push origin main --follow-tags`, then update the Milestones table in PROGRESS_V2.md.
- **No GitHub Actions**: no `.github/workflows/*`, no `gh workflow` / `gh run`, no releases, no Pages deployments, no repo-settings changes (except the rename).
- **No manual or owner-involved testing.** Only automated local checks count (Playwright Chromium with the extension loaded, virtual WebAuthn, `php -S`, `wrangler dev --local`, local Postgres or the test-store, mocked GitHub/AI/SMTP). Never deploy anywhere. Owner-only items go under "Owner later (non-blocking)" in PROGRESS_V2.md; never wait or ask.

## Non-negotiables

1. **Typed values are never recorded, stored, exported or logged.** Fill steps reference `{ kind: "variable" | "secret" }`. Literal values only for select options and key names.
2. **Redaction happens in the client before upload.** Servers never receive un-redacted pixels and never process images (no sharp, Imagick, headless Chrome in server code paths).
3. **One API contract.** If you change an endpoint, change `docs/v2/storage-api.openapi.yaml`, all three server targets and the contract tests in the same PR.
4. **Schema first.** Changes to guide data go through `packages/schema` with a migration and a version bump note.
5. **No secrets in client bundles.** Tokens are scoped, revocable, stored hashed server-side.

## Agent-operable UI (every screen)

Agents drive this app through the accessibility tree. Treat these as acceptance criteria, not polish.

- Native elements first: `<button>`, `<a href>`, `<input>`, `<select>`, `<dialog>`. Icon-only buttons need `aria-label`.
- Landmarks on every page: `header` (banner), `nav`, `main`, `aside` (complementary, labelled when repeated), `footer`.
- **Stable hooks:** `data-sd="<area>-<action>"`, kebab-case, never generated. Steps: `id="step-<n>"` + `data-sd-step="<n>"`. Examples used in Figma layer names: `capture-start`, `library-import`, `export-open`, `publish-confirm`, `ai-cleanup`, `guide-me`, `setup-continue`, `redaction-continue`, `pair-submit`, `capture-save`. Add new ones to the table in CODEX_HANDOFF_V2.md §10.
- Deterministic URLs for every state: `/g/:id/edit?step=4`, `/g/:id/export`, `/settings/devices`.
- Keyboard-complete: reorder with Alt+Up/Down, menus open on click/Enter (never hover-only), Esc closes overlays, visible focus ring.
- Canvas editor keeps a parallel DOM layer list (role=listbox) with numeric x/y/w/h fields, so agents can add or move a blur box without dragging.
- No agent traps: no virtualised list without search/"show all", toasts mirrored to an `aria-live` region and an activity log, no closed shadow DOM, real `role="dialog"` with labelled buttons.
- WebMCP: feature-detect `document.modelContext ?? navigator.modelContext`; register the same tools as packages/mcp. Never required for the UI to work.

## Design rules (from Figma "StepDoc - Scribe", page "StepDoc v2")

- Tokens only (`docs/v2/design-tokens.json` → CSS custom properties `--sd-*`). No raw hex in components.
- **Light is the default theme**; dark is `[data-theme="dark"]` (and "System").
- **No glow effects. No italics. No strokes on navigation bars.** Separation by surface tint; shadows only for floating layers.
- One accent (ember) for primary actions, the click marker and focus. `agent/*` colours only for agent-facing affordances.
- Geist + Geist Mono, self-hosted woff2.
- Match Figma components 1:1 by name and props (Button kind/size/icon, Badge tone, StepRow state, NavItem active, Segment selected, Input state, Toggle on).
- Ledgerly in the mocks is a fictional third-party app used as screenshot content. Do not build it.

## Working style

- Latest continuation, 2026-11-30: after 0.2.5, the owner explicitly says continue till the SAME three-hour cap. Continue high-value single-user work without package approval until the original 12:38:41 UTC deadline. The 0.2.6 batch covers safe private imports/restore confirmation, bulk guide actions and selected backups, text recovery preview, storage protection and accurate target downloads, Duplicate step/Undo/Redo, browser launchers, and focused fixes reproduced in those paths. Preserve existing server publication guards; no API/schema expansion, live account access or broad test matrices. Rebuild all downloads and push main directly before the cap.

- Subsequent owner extension, 2026-11-30: keep extending the high-value single-user plan within the SAME three-hour cap, without per-feature approval during this batch. The original start is 09:38:41 UTC and deadline 12:38:41 UTC (18:38:41 Asia/Dhaka); do not reset it. Add collection rename/combine/ungroup and new-guide inheritance, private duplication and reversible archive/restore, then rebuild all downloads and smoke-check the changed flows. Do not add work just to fill the time. The deferred full-handoff scope stays deferred; no automatic continuation after this batch.

- Latest owner scope, 2026-11-30: minimize the remaining work to high-value essentials and finish within three hours combined. The selected release scope is protected content-version recovery, basic guide collection assignment/removal, refreshed compiled downloads for every target, and focused smoke checks. This authorizes the combined batch and its packaging fixes without per-feature approval. Team/collaboration administration, full collection access controls, further backend parity/maintenance, GitHub publishing and MCP/WebMCP/replay are deferred backlog, not blockers for this single-user release. Keep the original full-handoff checklists truthful; do not automatically start deferred work after this release. Commit/push main directly, no PR.

- Owner testing update, 2026-11-30: follow [FOCUSED_TEST_PLAN.md](FOCUSED_TEST_PLAN.md). Begin with a rough inspection of a recorded failure and its nearest code/test, make explicit evidence-based assumptions, and test that defect/changed path only. Expand inspection or add adjacent checks only when specific evidence justifies it. Skip broad verification/regression matrices and speculative coverage; do not audit every subsystem before acting. No new implementation package is authorized by this testing-plan update.

- Owner update, 2026-11-30: Days 1–7 are delivered. Day 7 adds the compiled offline-client kit/browser-app ZIPs, startup/backup/release handoff, checksums and an exact-kit smoke receipt. Day 6's site downloads and Day 5's optional AI settings/review remain; use local mocked providers only, without accessing billed AI accounts or making live AI calls. The owner requested smoke tests only and will perform broader testing later; this supersedes the full `pnpm verify` pre-commit requirement and the no-owner-testing rule unless the owner changes that preference. Commit/push directly to `main` without a PR. The seven-package plan is delivered, but the full v2 handoff remains incomplete. Ask before another implementation package; none is authorized. This approval boundary supersedes automatic continuation between packages.

- Follow the loop protocol in CODEX_HANDOFF_V2.md §15: one unit of work per run, verify, record in PROGRESS_V2.md, commit, push `main` directly without a PR.
- Subsequent owner approval, 2026-11-30: Node v1 → v2 migration is authorized with local fixtures, smoke tests only, direct main and no PR. Latest steering prioritizes downloads for every deployment type and requires updating/pushing the landing page and repository README before continuing migration. This authorizes the download-packaging fix; resume the already-approved migration after that push without asking again.
- Conventional commits. No `any`, no unexplained `@ts-ignore`.
- When something needs credentials, a live service or a decision, use the defaults in CODEX_HANDOFF_V2.md §16, log it under "Owner later", and take the largest unblocked task.
