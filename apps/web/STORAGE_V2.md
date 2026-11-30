# Node sign-in, storage and capture

The Node target implements the existing Storage API v1 guide/history/blob
surface through Next.js route handlers, a real Postgres database and private
Supabase Storage. Guide data stays guide@1. Image bytes are stored unchanged;
all redaction, compositing and exports run in the client.

Day 5 adds optional [private AI provider settings and reviewed cleanup](../../docs/v2/AI.md)
on the existing API. Run `db:migrate` for the additive, workspace-RLS-constrained
settings-column grant. AI stays off until an owner configures a provider/model
and explicitly enables it; all automated provider tests use local mocks.

Day 4 adds the existing hosted SPA, passkey/recovery/optional-email sign-in,
extension pairing and private capture ingestion. Set `STEPDOC_NODE_V2=1` to
serve the v2 app and block legacy Next pages/API/image-processing routes.
Without that explicit flag the legacy single-user app remains private, as
required by its setup instructions. The [local v1 migration tool](MIGRATE_V1.md)
copies selected legacy guides/images into private v2 drafts with client masking
and safe reruns. Collaboration, public
publishing and full target parity remain later work; health advertises only
implemented capabilities.

## Private configuration and setup

Use Node.js 22.12+ and the repo's pinned pnpm. Merge the v2 variables from
[.env.storage.example](.env.storage.example) into the private
`apps/web/.env.local`; retain any existing v1 configuration. The v2 variables
are separate from the legacy Supabase client. No database credential or storage
key belongs in `NEXT_PUBLIC_*`, the SPA, extension, URLs or request query strings.

`STEPDOC_DATABASE_ADMIN_URL` is used only by the private CLI for migration and
administration. It must have permission to create the private schema and roles.
`STEPDOC_DATABASE_URL` uses a separate login with membership in
`stepdoc_v2_app`, without schema ownership, superuser or bypass-RLS rights.
The HTTP path rejects a privileged database login.

From the repository root, after configuring the private administration URL:

```powershell
pnpm install --frozen-lockfile
pnpm --filter @stepdoc/web storage:admin db:migrate
pnpm --filter @stepdoc/web storage:admin auth-key:create
'{"name":"stepdoc_runtime"}' | pnpm --filter @stepdoc/web storage:admin runtime:create
```

The runtime command returns its connection URL once. Save it as
`STEPDOC_DATABASE_URL` in the same private env file. The password is generated
locally; only a SCRAM verifier enters role DDL. Do not put it in shell arguments
or source control. The CLI can read another private file with
`--env-file <path>`; that option loads only the named file. Normally the CLI
loads `apps/web/.env.local` and `.dev.vars`. `auth-key:create` writes a generated
256-bit key to the ignored `.dev.vars`, never stdout, and refuses overwrite.
Back up that file privately; changing the key invalidates outstanding
recovery, email and pairing codes, and makes old encrypted AI settings unreadable.
An isolated key file can be created with
`auth-key:create --auth-key-file <path>`.

Configure `STEPDOC_STORAGE_URL` and `STEPDOC_STORAGE_KEY` for a server credential
able to administer the named private bucket, then run:

```powershell
pnpm --filter @stepdoc/web storage:admin bucket:create
'{"name":"My workspace"}' | pnpm --filter @stepdoc/web storage:admin workspace:create
```

Use the returned workspace ID:

```powershell
'{"workspaceId":"<workspace-id>","email":"owner@example.com","name":"Owner"}' | pnpm --filter @stepdoc/web storage:admin owner:create
pnpm --filter @stepdoc/web build
pnpm --filter @stepdoc/web storage:start
```

`owner:create` returns a one-use recovery code. Open `http://localhost:3000/`,
choose recovery sign-in, enter the owner's email/code, then enroll a passkey
and save the ten new recovery codes. No SMTP is needed. Use a hostname for
passkeys and HTTPS outside loopback. `storage:start` loads the private key file;
the other server variables come from `.env.local`. To create another member,
use `member:create` with the workspace ID, email, name and `owner|editor|viewer`
role through the same private CLI. The members management API is not shipped.

In Settings → Devices, create a five-minute pairing code. In the compiled
extension, enter this server's full API URL (default
`http://localhost:3000/api/v1/`) and code. The returned credential permits only
`capture:write` and `guides:read`, is tied to that exact extension origin and can
be revoked in Devices. The hosted editor uses its own HttpOnly cookie; extension
credentials never enter the page. A revoked connection retains the extension's
local capture for offline exports or later retry.

Optional SMTP variables are listed in the env example. Remote SMTP requires
verified TLS, using port 465/secure or STARTTLS on port 587. Email codes expire
after ten minutes and allow five guesses; responses do not disclose membership
or delivery success. Rate buckets use server-wide and hashed-email/issuer
identities, rather than trusting forwarded IP headers. Passkey challenges are
one-use, origin/RP-bound and require user verification. Cookie sessions rotate
on sign-in and role changes; bearer permissions follow the issuing member's
current role. Explicit invalid bearer credentials never fall back to cookies.

For a separate API client:

```powershell
'{"workspaceId":"<workspace-id>","name":"Private API client","scopes":["guides:read","guides:write"]}' | pnpm --filter @stepdoc/web storage:admin token:issue
```

Tokens are shown once and stored hashed. Supply one to an `HttpAdapter` bearer
provider or `Authorization: Bearer <token>` on the configured API prefix.

```powershell
'{"id":"<token-id>"}' | pnpm --filter @stepdoc/web storage:admin token:revoke
```

CLI results are one JSON object; errors contain a fixed code/message without
driver text or input bodies. Administrative commands are not HTTP routes.
Use private database/storage backups and preserve the credentials separately.
These commands administer the database and bucket you configure. This
implementation is verified exclusively against local fixtures and has not been
deployed or linked to a live account.

## Data, permissions and request boundaries

The CLI applies the additive, CLI-generated storage and auth/capture migrations. It uses a
transaction-scoped advisory lock and a SHA-256 migration receipt, and refuses
changed migration bytes. It does not apply the old Supabase bootstrap or alter
`public.guides`, `public.steps` or the v1 screenshot bucket.

The private `stepdoc_v2` schema is not a browser Data API schema. Every table
has RLS enabled. Each pooled application transaction sets bound, local workspace
or token context; commit/rollback clears it. Runtime grants allow only the
needed storage operations. A bounded server authentication broker sets a local
auth context for credential tables; it does not bypass guide workspace policies.
Runtime token grants permit issuance, revocation and last-seen updates, never
scope changes. Trigger functions use
invoker rights and a fixed search path; PUBLIC receives no schema/table/function
access. History cannot be updated/deleted even through ordinary owner SQL.

Guide writes transactionally update the normalized document, immutable version,
metadata-only audit and search/summary projection. `If-Match` uses an atomic
version condition; concurrent stale writes receive 409 and the current version.
Filtered pagination uses query/workspace-bound opaque cursors and Unicode text
matching. Trash hides current/history/blob reads while retaining archived data.

The bucket must be private. The server rechecks it before uploads/reads and
never returns signed/public URLs, requests image transformations or processes
pixels. Uploads accept bounded PNG/WebP raster transports; retrieval checks
length and SHA-256 before returning unchanged bytes. Failed associations remove
only their own unreferenced upload; uncertain database acknowledgements retain
private objects for operational reconciliation. This follow-up also applies to
objects interrupted before association.

`STEPDOC_ORIGIN` is an exact canonical HTTPS origin, or HTTP on loopback.
`STEPDOC_API_PATH` supports prefixes such as `/tools/api/v1`. Registered
extension origins receive exact CORS responses, including a revoked device's 401;
origin-bound writes require that origin. Pairing claim alone accepts a new
valid extension origin before registration. Cookie writes require the canonical
same origin. JSON is
bounded to 1 MiB; images default to 16 MiB and can be reduced. Pool size is eight,
with connection/query/idle-transaction bounds. Remote Postgres connections
require certificate verification; use the operating environment's trusted CA
configuration for a private CA. Downgrade URL parameters are rejected.

Capture upload staging binds workspace, guide UUID, issuing credential, step
and image role. Pending bytes are unreadable through the API. Promotion checks
every association again and commits guide, images, history and search in one
transaction. Independent writers serialize retries and return the current
guide without overwriting subsequent edits. Revocation is rechecked after
object uploads. Open redactions, typed literals and invalid raster envelopes
are rejected. Cleanup expires only abandoned staging older than 24 hours;
committed images remain private and intact. No server pixel processing runs.

## Automated qualification

```powershell
pnpm test:contract --target=node
pnpm --filter @stepdoc/contract test:node:extension
pnpm verify
```

The Node contract command compiles the actual SPA and Next app, starts two production
Next processes and provisions an isolated `postgres:17.6-alpine` container on a
pinned loopback port. Docker and that local image must be available. No existing
database or unrelated container is used. Cleanup targets only the fixture-owned
processes/container; private state and diagnostics remain under ignored
`test-results/`. No credentials enter process arguments or diagnostics.

The same thirteen storage, eight authentication and eight capture assertions
used for PHP/Cloudflare run unchanged. Native cases check permissions/RLS and pooled context, late SQL
rollback, concurrent upload cleanup, public-bucket/redirect/corruption rejection,
the actual private CLI, unchanged v1 data, and durability across actual Postgres
and Next restarts. Virtual WebAuthn, local SMTP and the actual hosted app verify
first-owner onboarding, enrollment, recovery and Devices. Native fault tests
exercise expiry, role changes/deletion, staged replacement/deduplication,
transaction rollback and in-flight revocation. The compiled Chrome extension
pairs, saves a large masked capture, reopens/edits/exports it, and revokes its
connection. Five Node unit cases cover TLS/SMTP/configuration bounds,
stream cancellation and strict JSON decoding. Supabase Storage is replaced by
a private local HTTP/file fixture at the SDK boundary; no live service is used.

The Supabase 3.4.0 CLI creates the migration file. Its advisor/list commands
target the default local Supabase stack, which is not the isolated raw-Postgres
fixture. Local role/ACL/RLS/immutability assertions provide the checked evidence;
a production Supabase advisor run remains separate. No remote fallback is used.

References: [Postgres connections](https://supabase.com/docs/guides/database/connecting-to-postgres),
[private storage](https://supabase.com/docs/guides/storage/security/access-control),
[Postgres row policies](https://www.postgresql.org/docs/17/ddl-rowsecurity.html),
[transaction isolation](https://www.postgresql.org/docs/17/transaction-iso.html),
[database privileges](https://www.postgresql.org/docs/17/ddl-priv.html).
