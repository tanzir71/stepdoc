# StepDoc

[Source](https://github.com/tanzir71/stepdoc) · [MIT licence](LICENSE)

The `main` branch implements [CODEX_HANDOFF_V2.md](CODEX_HANDOFF_V2.md), with direct commits and no PRs per the owner's instruction. See [PROGRESS_V2.md](PROGRESS_V2.md) for the current milestone and local verification evidence.

Downloads are available for every deployment type:

| Deployment | Download | Setup |
|---|---|---|
| Browser / extension | [Complete compiled client kit](site/downloads/stepdoc-offline.zip) · [Browser app](site/downloads/stepdoc-browser.zip) | Extensions need no backend/build tools; the optional app needs a static server. |
| PHP shared hosting | [Ready-built PHP ZIP](site/downloads/stepdoc-php.zip) | Includes dependencies and the compiled app. Open its `create-setup-key.html`, save your private key and upload the generated hash file outside `public/`; then open `/setup`. PHP 8.1+, PDO SQLite and HTTPS; no Node/Composer on the host. |
| Cloudflare | [Worker deployment ZIP](site/downloads/stepdoc-cloudflare.zip) | Compiled Worker/app, D1 migrations and admin tool. Install Wrangler; configure your own D1/R2, origin and private key. |
| Node + Postgres | [Node deployment source ZIP](site/downloads/stepdoc-node.zip) | Includes the compiled SPA, locked Node sources, Dockerfile and setup guide. Install/build on the target platform and configure private Postgres/Storage. |
| GitHub Pages / static host | [Ready-to-host example site ZIP](site/downloads/stepdoc-static-site.zip) | Extract/upload as-is. Export your own guides through **Documentation site ZIP** in the editor. |

[All-target metadata](site/downloads/deployments.json) ·
[All-target SHA-256 checksums](site/downloads/deployments-SHA256SUMS.txt) ·
[Create a private PHP setup key locally](site/docs/php-setup-key.html).
Downloads contain no configured hosting account, database credentials or deployment.

Contributors rebuild these packages with `pnpm release:build` followed by
`node scripts/package-deployments.mjs`. The latter uses the locked PHP dependencies,
compiled Worker/client and explicit tracked Node sources; no hosting deployment is run.

Download the [complete offline release kit](site/downloads/stepdoc-offline.zip)
and open its `START_HERE.md`. It contains the three compiled extensions, an
optional [compiled browser app](site/downloads/stepdoc-browser.zip), instructions
and licenses. [Checksums](site/downloads/SHA256SUMS.txt),
[release metadata](site/downloads/release.json) and the
[smoke receipt](site/downloads/smoke-results.json) identify the exact delivery.
Qualification is **smoke tests only**; see the [release handoff](docs/v2/RELEASE.md)
for install/backup instructions and remaining work. The extensions need no Node,
build tools or backend; the optional browser app needs a local/static web server.

Use the compiled extension: [Chrome ZIP](site/downloads/stepdoc-chrome.zip), [Edge ZIP](site/downloads/stepdoc-edge.zip), or [Firefox ZIP](site/downloads/stepdoc-firefox.zip). Unzip it and load the compiled manifest/folder as described in the [install guide](site/docs/index.html#browser). Node.js, build tools and a backend are not needed. These are unsigned local builds; store signing/listings remain separate.

The v2 extension includes the full local library and editor, capture, redaction and portable image bundles using IndexedDB/OPFS. Export **PDF** through native **Print / Save as PDF**, self-contained **HTML** with embedded fonts/images, Markdown, DOCX, `.stepdoc`, guide.json, Playwright and SKILL.md. These exports work on-device without a backend, including offline. [Version and SHA-256 metadata](site/downloads/extensions.json) accompanies each compiled ZIP.

The **0.2.6 compiled extension** includes [downloadable documentation sites](docs/v2/OFFLINE_SITES.md). In **Export & publish → Documentation site ZIP**, choose one guide, its collection or the library. Extract the ZIP and open `index.html`: human/text/code views, search, local images/fonts and agent files work offline. Open redactions block the download. An optional final public URL adds canonical links and a sitemap.

The 0.2.6 single-user release adds **basic collections** and **content version restore**. In a guide's title/details dialog, enter a collection name and choose Done; the guide appears in that collection. Clear the name to remove it. Collections are lightweight guide groups; empty groups disappear automatically.

Use **Manage collection** to rename or combine groups, or ungroup their guides without deleting content. New guides created inside a collection inherit it. Guide details also offers **Duplicate guide**, which creates an independent private draft with redacted image copies, and reversible **Archive guide / Restore draft**. Archived guides remain under Archived and are excluded from collection/library site exports.

In **Inspector → History → Restore**, recover an older guide's text/details and step order as a new private draft. Current screenshots, annotations and redactions are retained; deleted steps return without screenshots. Existing history remains available, including JSON downloads. This works through the same storage API in the extension, browser app and hosted clients.

The owner capped final work at three hours: these essentials, focused smoke checks and refreshed downloads define this release. Team administration/comments/branding, full server API/maintenance parity, GitHub publishing and MCP/WebMCP/replay remain deferred backlog rather than launch requirements. See [release scope and evidence](docs/v2/RELEASE.md).

The extended 0.2.6 delivery adds **Select guides** for up to 50 guides: assign/remove a collection, archive/restore private drafts, back up just the selection, or export a selected documentation-site ZIP. The site uses the existing redaction gate and excludes archived guides; no collection changes or deployment are needed. Selections and batch actions survive URL reloads. **Duplicate step** keeps current visual layers and variable/secret references; it supports the existing Undo/Redo controls and keyboard shortcuts. History restore previews saved text before confirmation, without loading old images.

Workspace imports show guide/step/image counts before restoring private, unverified copies, with progress and cancellation. JSON imports contain no image payload and discard foreign image references; use a `.stepdoc` bundle for screenshots. In **Settings → Storage & deploy**, request browser eviction protection, export a transfer archive, and download the chosen server/client package. Protection depends on the browser and complements backups.

For the optional compiled browser app, Windows users can double-click `start-stepdoc.cmd`; macOS/Linux users can run `sh start-stepdoc.sh`. Node.js 22.12+ is still required. The launcher opens the ready local app at the stable loopback address; `--no-open` keeps headless use available.

When updating an unpacked extension, reload it in the browser's extension manager and refresh the pages you want to capture.

Optional [AI cleanup](docs/v2/AI.md) now works through your PHP, Cloudflare or Node
server. Owners configure encrypted provider settings; the hosted editor and
paired extension send redacted text only after an explicit request. Review and
select proposals before applying them. AI is off by default, provider keys stay
on the server, and offline cleanup/exports remain available without one.

Back up a workspace from **Settings → Storage & deploy → Export everything (.stepdoc)**. Restore with **Import** in the destination library; guides become private copies and existing guides are kept. Workspace archives include up to 500 current guides and their redacted images, within 256 MB. Trash, version history and credentials are excluded. Export a backup before clearing browser data or removing an extension profile.

Contributors can run `pnpm install --frozen-lockfile` and `pnpm build:extension` to compile all three browser packages. ZIPs are written to `dist/` and `site/downloads/`. The browser SPA also runs with `pnpm dev` at <http://127.0.0.1:3200>; see [apps/app/README.md](apps/app/README.md). Remaining v2 parity work is tracked in the handoff and progress log.

For the complete client kit, run `pnpm release:build`, `node scripts/release/smoke-essentials.mjs`, then
`pnpm release:check`. The build starts with a pending smoke receipt; only the
actual successful smoke run marks it passed. No deployment or GitHub release
is created by these commands.

The [Cloudflare Worker](servers/worker/README.md) serves the hosted app with passkey/recovery/optional-email sign-in, extension pairing, scoped capture uploads, D1 guide/history storage and private R2 images. Local first-owner setup works without email. Run `pnpm test:contract --target=worker` and `pnpm --filter @stepdoc/contract test:worker:extension` for actual local bindings, browser sign-in and loaded-extension checks.

The [Node target](apps/web/STORAGE_V2.md) serves the v2 SPA and Storage API through Next.js, a separate Postgres schema and private Supabase Storage. Passkey/recovery/optional-email sign-in, extension pairing and capture ingestion have automated local Postgres/browser/compiled-extension coverage. Set `STEPDOC_NODE_V2=1` to enable the hosted app and block legacy routes. Run `pnpm test:contract --target=node`. The [v1 migration tool](apps/web/MIGRATE_V1.md), included in the Node download, copies selected legacy guides into private v2 drafts, masks images in a local browser and preserves later destination edits on reruns. It has local fixture smoke coverage; full target parity remains open and legacy mode stays private.

## Legacy v1 reference

The setup and product documentation below describe the shipped v1 app, available with `pnpm dev:legacy`, until the v2 targets reach parity.

[Website](https://stepdoc-guides.vercel.app/) · [Generated HTML guide](https://stepdoc-guides.vercel.app/demo)

> Record a browser workflow once; get an editable, exportable step-by-step guide — like Scribe, but self-hosted in **your** Supabase project.

## What is this?

StepDoc is a Chrome extension + web app pair. Click **Start capture**, do the task (open a page, click buttons, fill forms), click **Stop & open** — and StepDoc turns the session into a numbered guide with annotated screenshots you can edit and export (Markdown, HTML, PDF).

It is deliberately a **single-user internal tool**: do not expose the main web app publicly. Only `/p/{publicId}` (read-only shared guides) is intended for public access.

## Privacy by design

- Typed values are **never** collected — inputs are recorded only as actions ("typed into the Email field").
- Password, email, and sensitive autocomplete fields are pixelated *before* the screenshot persists.
- All data and screenshots live in your own Supabase project.
- Editing is non-destructive: blur/crop/annotation layers are stored separately and flattened server-side for viewing, so originals stay untouched.

## Architecture

```
Chrome (any page you're documenting)
┌─────────────────────────────────┐
│  apps/extension (MV3)            │
│  records clicks/typing as        │
│  ACTIONS (never typed values),   │
│  screenshots each step,          │
│  pixelates sensitive fields      │
│  BEFORE anything persists        │
└──────────────┬──────────────────┘
               │ sends captured steps
               ▼
┌─────────────────────────────────┐        ┌──────────────────────────┐
│  apps/web (Next.js)              │  ────► │  your Supabase project    │
│  editor: text, reorder, markers, │        │  Postgres: guides, steps  │
│  blur/crop/annotate (layers) ────┼──────► │  Storage: screenshots     │
│  server-side flatten on save     │        │  (service-role key stays  │
│  viewer: /p/{publicId} read-only │        │   server-side only)       │
│  exports: MD ZIP · HTML · PDF ·  │        └──────────────────────────┘
│  rich text · iframe embed        │
└─────────────────────────────────┘
```

The security-critical line: the Supabase **service-role key** lives only in server-side env (`.env.local`, never `NEXT_PUBLIC_`), so the browser never holds credentials that could read your whole project.

## Getting started (from zero)

### Prerequisites

| Tool | Why | Get it |
|---|---|---|
| Node.js 20.9+ | Everything | <https://nodejs.org> |
| pnpm 10 | Monorepo manager | `npm install -g pnpm` |
| Supabase account (free) | Data + screenshot storage | <https://supabase.com> |

### 1. Install

```bash
pnpm install
```

### 2. Set up Supabase

1. Create a Supabase project (free tier is fine).
2. In its **SQL editor**, paste and run `apps/web/supabase/migrations/20260710190000_initial_stepdoc.sql`.
3. Copy `apps/web/.env.example` to `apps/web/.env.local` and fill in the project URL and the **server-only service role key**. Never put that key in a `NEXT_PUBLIC_` variable.

### 3. Run the web app

```bash
pnpm dev:legacy
```

Open <http://localhost:3000>.

### 4. Build and verify the extension

```bash
pnpm --filter @stepdoc/extension build -b chrome
pnpm --filter @stepdoc/extension test:browser
```

WXT outputs `.output/chrome-mv3`, `.output/edge-mv3` and `.output/firefox-mv3`
under `apps/extension`. Automated verification loads the Chrome build in a
temporary Playwright Chromium profile and lints Firefox; no owner installation
is needed. The extension's **Open library** link runs the local SPA in a full
tab. The retained v1 capture controls use the web app URL configured in extension
settings (default `http://localhost:3000`). See [extension details](apps/extension/README.md).

## Usage

Click **Start capture**, complete a browser workflow, then **Stop & open**. In the editor: adjust guide text, reorder or delete steps, add section headers/manual steps, upload images, move/resize/remove click markers, and draw blur/crop/annotation layers. Saves regenerate flattened viewer images server-side.

Viewer actions: Markdown ZIP, standalone HTML, PDF export, Copy Markdown, Copy rich text, public UUID sharing, and iframe embed snippets.

## Commands

| Command | What it does |
|---|---|
| `pnpm dev` | v2 browser SPA at 127.0.0.1:3200 |
| `pnpm dev:legacy` | v1 Next development server at localhost:3000 |
| `pnpm test:a11y` | v2 route accessibility snapshots and axe |
| `pnpm build` | Build all workspaces |
| `pnpm verify` | Lint, strict typecheck, unit tests, Playwright e2e, production builds |

Automated local verification: `pnpm verify` includes Playwright Chromium with the local test-store. The v1 manual checklist is historical; v2 acceptance uses automated checks only. Live installations and deployments are tracked under "Owner later (non-blocking)" in `PROGRESS_V2.md`.

## Troubleshooting

- **Extension captures nothing** → confirm the app URL in extension settings matches where the web app runs, and reload the extension after rebuilding.
- **Screenshots missing in guides** → check the Supabase Storage bucket exists (created by the migration) and the service key in `.env.local` is correct.
- **Public link works but editor doesn't** → by design; the editor is meant for you only, behind your network. Keep it unexposed.
