# Cloudflare storage foundation (Day 1)

This package implements the existing Storage API v1 guide/blob/history surface
with Hono, D1 and a private R2 binding. It is a locally tested storage foundation,
not the completed Cloudflare product. Browser sign-in, owner enrollment, pairing,
capture ingestion, publishing, AI, collaboration and MCP remain unavailable.
`/health` reports those capabilities as false. The existing offline extension
continues to work without this server.

## Run locally

Use Node.js 22.12+ and the repo's pinned pnpm. From the repository root:

```powershell
pnpm install --frozen-lockfile
pnpm --filter @stepdoc/worker db:migrate
'{"name":"Local workspace"}' | pnpm --filter @stepdoc/worker exec tsx scripts/admin.ts workspace:create
```

Use the returned workspace ID to issue a scoped token:

```powershell
'{"workspaceId":"<workspace-id>","name":"Local editor","scopes":["guides:read","guides:write"]}' | pnpm --filter @stepdoc/worker exec tsx scripts/admin.ts token:issue
pnpm --filter @stepdoc/worker dev
```

The server listens on `http://localhost:8787/api/v1/`. The CLI returns a token
once; D1 stores its SHA-256 hash. Send it as `Authorization: Bearer <token>` from
a local API client or the existing `HttpAdapter`. Tokens are never embedded in
the SPA, a query string or the compiled browser extension. For example, with a
private `STEPDOC_TOKEN` environment variable in PowerShell:

```powershell
Invoke-RestMethod http://localhost:8787/api/v1/guides -Headers @{Authorization="Bearer $env:STEPDOC_TOKEN"}
'{"id":"<token-id>"}' | pnpm --filter @stepdoc/worker exec tsx scripts/admin.ts token:revoke
```

An extension-bound administrative token also accepts an `origin` property
(`chrome-extension://<id>` or `moz-extension://<uuid>`). Only exact registered
origins pass CORS. Any supplied origin must match that token; writes require
its registered Origin. Privileged Chrome GET requests may omit Origin, as on
the PHP target. A revoked device can receive its CORS-readable 401 but cannot
read or write data. Pairing through the extension UI is a Day 2 deliverable.

The admin CLI is local-only: it uses `getPlatformProxy` with remote bindings and
dotenv loading disabled. It has no HTTP endpoint. `--config <path>` and
`--persist-to <directory>` select a local configuration and state directory.
When using a custom directory, pass it to both the CLI and every Wrangler local
command. The CLI adds `/v3` for the proxy, matching Wrangler's persistence layout.
Never use these commands to administer a deployed database.

## Implemented contract

- Anonymous `GET /health`, including real migration/bucket checks.
- Scoped guide CRUD, query-bound pagination, case-insensitive Unicode substring
  search, collections filters, review/replay filters and safe fixed JSON errors.
- Optimistic `If-Match` saves, immutable unlimited version rows and version reads.
- Multipart PNG/WebP blob persistence with size/MIME/signature/hash checks.
  Original bytes are preserved. There is no pixel decoding or server compositor.
- Workspace isolation, private blob access, soft deletion and metadata-only audit
  entries. Guide writes cannot change public publishing state.

`STEPDOC_API_PATH` supports installation prefixes (for example
`/tools/api/v1`). `STEPDOC_ORIGIN` must be a canonical HTTPS origin or HTTP on
loopback. `STEPDOC_PAGE_SIZE` is 1–100. Blob uploads are bounded to 16 MiB by
default, configurable downward with `STEPDOC_MAX_UPLOAD_BYTES`. JSON requests
and normalized guide documents are limited to 1 MiB. These limits are reported
in health; the client must respect the selected target's limits.

## Persistence and concurrency

Wrangler applies `migrations/0001-storage.sql`. D1 stores guide JSON, separate
bounded search/summary projections, versions, hashed tokens and audit metadata.
Keeping search projections in a separate table also avoids doubling the guide
row's size. Stored guide identities/versions are checked on reads.

Creates and compare-and-swap updates use transactional D1 batches. Database
triggers validate same-guide blob references and append history/audit rows in
that transaction. A losing writer cannot change the projection, append a
version or overwrite a newer guide. Soft deletion hides current/history/blob
reads while retaining their data. History rows reject ordinary SQL mutation.

R2 objects become reachable only after their D1 association commits. A known
association failure removes that upload's own object. An uncertain D1 outcome
never deletes a possibly committed image. A process interruption can leave a
private, unreachable R2 object; reconciliation/garbage collection remains an
operational follow-up. Blob GET verifies length and SHA-256 before returning any
bytes. All API responses use private `no-store` headers.

R2 buckets must remain private: no public bucket domain, `r2.dev` exposure or
static-assets mapping. The configuration's database ID is a local placeholder;
real account/resource provisioning and live deployment are owner-later. This
package has no deployment script. Observability is disabled in its config.

## Automated checks and build

```powershell
pnpm test:contract --target=worker
pnpm --filter @stepdoc/worker test
pnpm --filter @stepdoc/worker build
pnpm verify
```

The Day 1 matrix runs the shared storage HTTP assertions against two production
Worker isolates in Wrangler's native multi-worker test harness. Both use the
same real local D1/R2 bindings. Transparent Node HTTP transports forward bytes
and headers; they implement no storage or administrative route. Wrangler's
ordinary local build adds its standard unused-request-body draining middleware,
so early size-limit responses complete correctly. Independent SQLite emulators
opening the same persisted file are not used for the concurrent-write test.

The fixtures compile the production bundle, apply actual local migrations and
provision private tokens. Additional checks verify transactional rollback,
immutable history, private metadata, missing/corrupt R2 objects, upload cleanup
and Worker reloads. A separate actual `wrangler dev --local` CLI process proves
local token issue/revoke, JSON size errors and unchanged guide/blob persistence
across process termination/restart. Its writable state stays outside Wrangler's
watched module directory, and cleanup stops only fixture-owned process trees.
No real Cloudflare account is involved. Sign-in/capture contracts are explicitly
outside Day 1's matrix.

`build` uses esbuild locally and produces `dist/worker.mjs`; it does not invoke
a deployment command. All local binding data, configuration secrets, generated
bundles and test fixtures are git-ignored. Guide@1 and Storage API v1 are unchanged.

Platform references: [D1 transactional batches](https://developers.cloudflare.com/d1/worker-api/d1-database/),
[D1 limits](https://developers.cloudflare.com/d1/platform/limits/),
[local persistence](https://developers.cloudflare.com/workers/local-development/local-data/),
[Wrangler's local platform proxy](https://developers.cloudflare.com/workers/wrangler/api/#getplatformproxy),
[native multi-worker test harness](https://developers.cloudflare.com/workers/testing/test-harness/),
[R2 binding API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/).
