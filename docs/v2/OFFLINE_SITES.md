# Downloadable documentation sites

Available in the compiled **0.2.3** Chrome, Edge and Firefox extensions and in the v2 browser/hosted editor. Site generation runs in client workers and needs no publishing account, AI, backend or deployment service. A hosted editor still reads its private guide records and images from its own storage server.

1. Open a saved guide and choose **Export & publish**.
2. Expand **Documentation site ZIP**.
3. Choose **This guide**, **This collection**, or **All guides**. Collection/library exports exclude archived guides. A single-guide export can explicitly include the archived guide being viewed.
4. Enter a site title. Optionally enter the final public **directory URL**, such as `https://example.com/project/docs/`.
5. Choose **Download site ZIP**. Extract the entire archive and open `index.html`, or copy the extracted contents to a static host, keeping every subdirectory.

Downloading creates a read-only public copy. It does not deploy anything, change a guide's status, create a public server link or configure GitHub Pages. Existing private document exports remain separate. Use `.stepdoc` or **Export everything** for an editable backup.

## Included files

The root contains a searchable collection library, `guides/index.json`, `llms.txt`, `robots.txt`, `.nojekyll`, font licensing and a README. Small libraries (at most 20 guides and 32 KiB of full Markdown) also include `llms-full.txt`. `llms.txt` stays below 9,900 UTF-8 bytes; every guide remains linked, with shorter titles when necessary.

Each guide has a stable, collision-checked directory derived from its collection and ID, an `index.html`, `guide.json`, `guide.md`, `replay.spec.ts`, `SKILL.md`, and local flattened PNG/WebP images. HTML includes self-hosted Geist font data, original bundled SVGs, JSON/Markdown alternates, HowTo JSON-LD, metadata, one heading, and ordered `#step-n[data-sd-step=n]` anchors.

The **Guide**, **Text**, **JSON**, **Markdown** and **Playwright** links use `?view=guide|text|json|md|playwright`; direct links, Back/Forward and offline `file://` viewing work. Text view exposes targets, expectations and variable references without screenshot content. Its semantic outline describes the guide structure; it is not a previously recorded browser accessibility snapshot. All steps are present and searchable; reading never depends on hover or lazy loading.

Search supports `/` to focus and Escape to clear; the query is retained in the URL. Clipboard buttons use the browser clipboard when available and explain how to select/download text when it is unavailable. **Print / PDF** prints the human guide even from a code view. Guide reading and companion downloads remain available with JavaScript disabled; search and view switching need JavaScript.

The optional public URL enables absolute canonical links and `sitemap.xml`. It is sanitized and never fetched. Without it, those two artifacts are omitted rather than pointing at an invented host. Re-export with the final directory URL when a sitemap is wanted. All internal navigation/assets remain relative, so a project prefix such as `/project/docs/` works.

## Redaction and consistency

Public site downloads block on **every open redaction** and on policy masks that have not been applied. Review those items in the editor's Redact tab and retry. The client gate reports the `redaction_open` / 423 domain error; it does not add or change an HTTP endpoint. Non-policy items intentionally marked **kept** retain their saved review decision.

Images are decoded, masked and flattened in the client before building the ZIP. Original screenshots, credentials, settings, history, variable examples and saved public-link settings are excluded. Fill/upload values remain variable/secret references; HTTP credentials, query strings and fragments are stripped from exported page URLs. Replay reads runtime environment variables and stops on manual or incomplete steps; a site export does not execute replay or claim new verification.

The exporter rereads the selected list and guide records after building, rejects changes, and supports cancellation. It downloads only after that final comparison. This protects against observed concurrent changes, without claiming a cross-guide database transaction. Missing/corrupt images fail the export. Limits are 100 guides, 1,002 archive entries, 8 MiB source metadata and 256 MiB total archive data; choose a smaller scope when a limit is reached.

## Local smoke evidence

`pnpm --filter @stepdoc/publish test` checks portable artifacts, path/URL safety, omission of private fields, redaction gates and malformed typed literals. `pnpm --filter @stepdoc/app exec playwright test e2e/site.spec.ts` exercises a real IndexedDB/image-worker download, multiple collections, archived exclusion, the source-change guard, extracted offline views/search, intrinsic SVG geometry, mobile overflow and a focused axe check. `pnpm --filter @stepdoc/extension test:offline` exercises the actual delivered Chrome ZIP, including the site and existing offline document exports.

These are local smoke checks under the owner's current testing preference. Full release qualification, GitHub API publishing, public-link endpoints, MCP/WebMCP and the replay CLI remain separate work. No deployment, billed provider request or account access is part of this package.
