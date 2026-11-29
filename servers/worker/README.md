# Cloudflare Worker

Day 5 adds [private AI settings and reviewed cleanup](../../docs/v2/AI.md).
AI is off by default. Owners explicitly configure and enable a provider; the
hosted editor and paired extension request redacted text proposals only.
Keep `STEPDOC_AUTH_KEY` with private backups: it also protects encrypted provider
settings. Localhost model endpoints refer to the Worker host, so production
Workers need a compatible endpoint reachable from Cloudflare. All automated
qualification uses local stand-ins, without a live provider or deployment.

StepDoc serves the compiled SPA and Storage API v1 from one Hono Worker, with
D1 for guides, history and authentication, and a private R2 bucket for images.
Sign-in supports passkeys, recovery codes and an optional Email Service binding.
The extension pairs with a short-lived code and uploads client-redacted captures,
including images larger than the JSON request limit. Offline mode remains usable
without a server.

Member administration is local CLI-only. Collection/member management APIs,
publishing, AI, analytics and MCP remain later work; health advertises their
capabilities as false. Verification uses local bindings, with no live account,
deployment, mail service or owner testing.

## Run locally and enroll the first owner

Use Node.js 22.12+ and the repo's pinned pnpm. From the repository root:

```powershell
pnpm install --frozen-lockfile
pnpm --filter @stepdoc/app exec vite build
pnpm --filter @stepdoc/worker admin key:create
pnpm --filter @stepdoc/worker db:migrate
'{"name":"My workspace"}' | pnpm --filter @stepdoc/worker admin workspace:create
```

`key:create` writes a new private `servers/worker/.dev.vars` file with a 32-byte
authentication key. It prints only a creation receipt and refuses to overwrite
an existing file. Keep it outside the static client directory and back it up
with D1/R2: recovery-code hashes depend on this stable key.

Use the returned workspace ID:

```powershell
'{"workspaceId":"<workspace-id>","name":"Owner","email":"owner@example.com"}' | pnpm --filter @stepdoc/worker admin owner:create
pnpm --filter @stepdoc/worker dev
```

The owner command returns one bootstrap recovery code once. Open
`http://localhost:8787/`, choose **Recovery code**, enter that email/code and
enroll a passkey. Acknowledge the ten new recovery codes to open the workspace.
The consumed bootstrap code cannot be reused. This path works without email.
Use a hostname such as `localhost`, rather than an IP address, for passkeys.

In **Settings → Devices & tokens**, create a pairing code. Enter the API URL
(`http://localhost:8787/api/v1/`) and code in the extension's **Pair server**
screen. Select the server destination, capture, review and save. The editor tab
uses its own browser session; the extension's credential stays in its private
vault. Pairing codes expire after five minutes and are one-use. Devices receive
only `capture:write` and `guides:read`; revoke them from Devices & tokens.

## Local administration and API tokens

```powershell
'{"workspaceId":"<workspace-id>","name":"Teammate","email":"editor@example.com","role":"editor"}' | pnpm --filter @stepdoc/worker admin member:create
'{"workspaceId":"<workspace-id>","name":"API reader","scopes":["guides:read"]}' | pnpm --filter @stepdoc/worker admin token:issue
'{"id":"<token-id>"}' | pnpm --filter @stepdoc/worker admin token:revoke
```

Members can be owner, editor or viewer. Role changes invalidate existing cookie
sessions; member-issued tokens are constrained to current permissions on every
request. Deletion removes member-linked credentials.

API tokens are shown once and stored as SHA-256 hashes. Send them through
`Authorization: Bearer <token>` or the existing `HttpAdapter` bearer provider.
Tokens never enter query strings, static HTML or compiled client bundles.
Extension-bound administrative tokens also accept an exact `origin` property
(`chrome-extension://<id>` or `moz-extension://<uuid>`).

Administration uses local `getPlatformProxy`, with remote bindings and general
`.env` loading disabled. `--auth-key-file <file>` selects a private key file;
the default is `.dev.vars`. Framework logging is disabled so stdout contains only
the JSON result. There is no HTTP admin route. `--config <file>` and
`--persist-to <directory>` select local config/state; use the same directory
with every local Wrangler command. The proxy adds `/v3`, matching Wrangler's
persistence layout. These commands do not administer deployed databases.

## Optional email sign-in

After configuring a verified sender in Cloudflare Email Service, configure:

```toml
[vars]
# Retain the other existing vars from wrangler.toml.
STEPDOC_MAIL_FROM = "stepdoc@example.com"

[[send_email]]
name = "EMAIL"
```

Both the sender and binding must exist before health enables Email code in the
UI. Codes last ten minutes, have request/guessing limits and are consumed
atomically. Unknown addresses and delivery failures share the accepted response.
Recovery/passkey sign-in does not depend on email. Tests replace this binding
with native Worker RPC and private in-memory delivery, without logging codes.

## Configuration and persistence

`STEPDOC_ORIGIN` must be a canonical HTTPS origin, or HTTP on loopback.
`STEPDOC_API_PATH` supports prefixes such as `/tools/api/v1`; SPA and editor URLs
use the same prefix. Static assets come only from `apps/app/dist` through the
`ASSETS` binding. No database, private key, R2 object or local config is mapped
into that directory.

`STEPDOC_AUTH_KEY` is a private 64-character lowercase hexadecimal secret. Use
the same stable key across instances sharing D1. Missing configuration disables
sign-in capability flags and never opens a browser-only fallback. The real
database ID, private bucket and production secret are owner-later; the config
contains a local database placeholder. There is no deploy script. Observability
is disabled.

`STEPDOC_PAGE_SIZE` is 1–100. JSON requests and normalized documents are bounded
to 1 MiB. Images default to 16 MiB each, configurable downward through
`STEPDOC_MAX_UPLOAD_BYTES`. Health reports the selected limits. Larger captures
use sequential multipart staging instead of embedding image data in JSON.

Both D1 migrations are required; guide@1 and Storage API v1 are unchanged.
Creates/optimistic saves transactionally update guides, immutable history,
metadata-only audit entries and a separate Unicode search/summary projection.
Query-bound cursors preserve filtered pagination. Soft deletion hides current,
history and image reads while retaining their data.

Captures reserve issuer-bound identities. Pending images remain unreachable
through the API, deduplicate by role/verified bytes and expire after a day when
abandoned. One D1 batch promotes only current referenced images and commits the
guide/history/projection. D1 checks deferred foreign keys at that commit.
Concurrent and unacknowledged-commit retries return the existing current guide,
preserving later editor changes. Stale staged-image replacements fail closed.

R2 stays private and byte-preserving: no pixel decoding, resizing or compositing.
Clients redact before upload. Reads verify length/SHA-256 before returning bytes.
Known failed writes remove only their own unreferenced objects; uncertain D1
acknowledgements retain private objects for later reconciliation. Orphan-object
maintenance remains an operational follow-up. Keep public bucket domains,
`r2.dev` exposure and static-asset mappings disabled for this bucket.

Authentication uses verified resident passkeys, one-use hashed challenges/codes,
seven-day rotating Secure/HttpOnly/SameSite=Lax sessions, exact-origin CSRF/CORS
and scoped revocable bearers. Supplied extension origins must match credentials;
writes require that origin. Privileged Chrome GET requests may omit Origin.
A bad bearer never falls back to a cookie. Revoked registered devices receive
a CORS-readable 401 without data access.

## Automated checks and build

```powershell
pnpm test:contract --target=worker
pnpm --filter @stepdoc/contract test:worker:extension
pnpm --filter @stepdoc/worker build
pnpm verify
```

Shared storage/authentication/capture assertions run against production Worker
isolates in Wrangler's native harness, sharing actual local D1/R2. Transparent
HTTP transports preserve bytes, headers and separate Set-Cookie values. Native
Chromium virtual WebAuthn verifies registration/signatures. Extra cases cover
hash privacy, expiry, counter rollback, role changes, nested issuers, capture
races, integrity failures and transaction rollback.

The hosted browser check follows first-owner recovery → passkey enrollment →
Devices pairing → restart → sign-out/passkey sign-in, with axe and loaded-image
checks. The actual compiled Chrome extension pairs, uploads a large masked
capture, opens the hosted editor, signs in, edits/reloads, exports DOCX and
revokes the connection. This same workflow also runs against PHP.

A separate actual `wrangler dev --local` process proves CLI provisioning and
revocation, session/capture persistence across termination, unchanged image bytes
and exclusive private-key creation. Writable state/logs stay outside the watched
module directory; cleanup stops only fixture-owned process trees.

`build` emits `dist/worker.mjs` with esbuild; it never deploys. Generated bundles,
binding data, credentials and test artifacts are git-ignored.

References: [D1 batches](https://developers.cloudflare.com/d1/worker-api/d1-database/),
[foreign keys](https://developers.cloudflare.com/d1/sql-api/foreign-keys/),
[local persistence](https://developers.cloudflare.com/workers/local-development/local-data/),
[platform proxy](https://developers.cloudflare.com/workers/wrangler/api/#getplatformproxy),
[native harness](https://developers.cloudflare.com/workers/testing/test-harness/),
[R2](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/),
[WebAuthn](https://simplewebauthn.dev/docs/packages/server),
[Email binding](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/).
