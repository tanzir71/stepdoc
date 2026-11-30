# StepDoc offline release — start here

The release kit contains compiled Chrome, Edge and Firefox extensions, an optional compiled browser app, licenses, checksums and usage notes. No build tool or backend is needed for the extensions. These are unsigned local packages; they are not browser-store listings.

## Install an extension

1. Extract `stepdoc-offline.zip`, then extract the ZIP for your browser from `extensions/` into a permanent folder.
2. Chrome: open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select the folder containing `manifest.json`.
3. Edge: do the same in `edge://extensions` using the Edge ZIP.
4. Firefox: open `about:debugging`, choose **This Firefox → Load Temporary Add-on**, and select the extracted Firefox `manifest.json`. The temporary add-on must be loaded again after restarting Firefox; signed permanent installation remains separate.
5. Open a regular web page and the extension controls. Choose **This browser**, then **Start capture**. Chrome/Edge use the side panel; Firefox uses a popup and full-tab review/editor. Browser-internal/restricted pages cannot be captured.
6. Perform the task, then choose **Stop & review**, review redactions, name the guide, and **Save**. The local library/editor opens with the retained steps and images.

When updating an unpacked extension, replace its files in the same permanent folder, reload it in the extension manager, and refresh pages you want to capture. The same folder preserves its unpacked identity; use a workspace backup before changing folders/profiles or removing an extension. Browser storage is tied to that extension/profile, not to this ZIP.

## Export and back up

**Export & publish** offers HTML with embedded images/fonts, Markdown, DOCX, `.stepdoc`, guide.json, Playwright and SKILL.md. **Print PDF** uses the browser's native **Save as PDF** destination. These exports run on-device without a backend. PDF is a native print flow, not a direct PDF download button.

Expand **Documentation site ZIP** to export this guide, its collection or the library. Extract the resulting ZIP and open `index.html` directly. It includes search, human/text/code views and agent files; open redactions block export. The optional final public directory URL adds canonical links and a sitemap. Downloading does not deploy anything. See [site details](docs/OFFLINE_SITES.md).

Use **Settings → Storage & deploy → Export everything (.stepdoc)** before removing browser data, changing profiles or moving the workspace. Restore through **Import** in the destination library. Guides become private copies; originals already present are retained. Archives exclude credentials, trash and version history. Collection/library site exports exclude archived guides. A documentation site is a read-only copy, not an editable workspace backup.

## Optional compiled browser app

Extract `browser/stepdoc-browser.zip` from the kit (or the separate browser ZIP) into its own folder. It includes the already-built app; no package install or compilation is needed. It needs an ordinary static web server, not a storage backend.

With Node.js 22.12+ available, open a terminal in that extracted folder and run:

```text
node serve.mjs
```

Open the printed `http://127.0.0.1:4173` address. The included server binds only to loopback, serves the local files, supports editor/settings deep-link reloads and has no API. Keep it running while using this app; it needs no Internet connection. Ctrl+C stops it. If the port is busy, stop the existing instance or deliberately use `node serve.mjs --port 4174`.

Keep the same hostname, port and browser profile for the same library. `localhost` and `127.0.0.1`, different ports, the extension, and a hosted server are separate storage origins. Back up/import to move data. Opening this app's `index.html` directly with `file://` is unsupported; exported documentation sites support that use. For another static host, serve the app at the origin root and route app URLs to `index.html`. Exported documentation sites also work under project subdirectories.

## Optional backends and AI

PHP, Cloudflare and Node sign-in/pairing/storage/capture foundations are in the [source repository](https://github.com/tanzir71/stepdoc). Their configuration/provisioning is separate from this offline kit:

- [PHP installation](https://github.com/tanzir71/stepdoc/blob/main/servers/php/INSTALL.md)
- [Cloudflare setup](https://github.com/tanzir71/stepdoc/blob/main/servers/worker/README.md)
- [Node setup](https://github.com/tanzir71/stepdoc/blob/main/apps/web/STORAGE_V2.md)

The kit contains no database, private setup/authentication key, configured deployment, provider account or AI key. Optional [AI cleanup](docs/AI.md) needs an owner-configured backend/provider and remains off by default. It sends redacted text only after an explicit request; review and select suggestions before applying them. Offline capture, local cleanup and exports work without AI.

## Checksums and qualification

Inside the kit, `release-manifest.json` and `SHA256SUMS.txt` describe the files and compiled artifacts. The separate download's `release.json` and `SHA256SUMS.txt` include the outer ZIP checksum. SHA-256 detects changed/corrupt files; it is not a publisher signature. In PowerShell:

```powershell
Get-FileHash -LiteralPath .\stepdoc-offline.zip -Algorithm SHA256
```

This delivery uses **local smoke tests only**, per the owner. The adjacent `smoke-results.json` records the exact kit checksum and checks actually run. It is not a full product, browser, accessibility, security or production-host certification. See [release scope and known limits](docs/RELEASE.md). Broader acceptance testing belongs to the owner; no live AI call, billed-account access, store submission or deployment is part of this package.

## Guide organization and recovery (0.2.5)

Click a guide's title to open Guide details. Enter a collection name and choose Done to group it; leave the name blank to remove it from the group. In Inspector → History, choose Restore to recover older text/details and step order as a private draft. Current screenshots and redactions are retained; deleted steps return without screenshots. The previous current version remains in history. Workspace backups contain current guides, not their entire saved history.

From a collection, choose Manage collection to rename it, combine it with another group, or ungroup its guides. Content/history are kept; if a move stops, retry updates the remaining members. Creating a guide inside a collection automatically adds it there. Guide details also offers Duplicate guide, which creates a private draft with independent redacted image files, and Archive guide / Restore draft. Find archived guides under Archived in the library; collection/library site exports skip them. A duplicate starts fresh history; the original's history stays with the original.
