# Node storage foundation

The Node target implements the existing Storage API v1 guide/history/blob
surface through Next.js route handlers, a real Postgres database and private
Supabase Storage. Guide data stays guide@1. Image bytes are stored unchanged;
all redaction, compositing and exports run in the client.

This is the Day 3 foundation. Browser sign-in, extension pairing, capture
ingestion, the hosted v2 SPA and v1 data migration remain later packages.
Health advertises those capabilities as false. Existing v1 pages/API remain
available until replacement parity; keep the whole Next server private as
required by the legacy setup instructions. The v2 API uses scoped credentials.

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
'{"name":"stepdoc_runtime"}' | pnpm --filter @stepdoc/web storage:admin runtime:create
```

The runtime command returns its connection URL once. Save it as
`STEPDOC_DATABASE_URL` in the same private env file. The password is generated
locally; only a SCRAM verifier enters role DDL. Do not put it in shell arguments
or source control. The CLI can read another private file with
`--env-file <path>`; it loads no general workspace env file.

Configure `STEPDOC_STORAGE_URL` and `STEPDOC_STORAGE_KEY` for a server credential
able to administer the named private bucket, then run:

```powershell
pnpm --filter @stepdoc/web storage:admin bucket:create
'{"name":"My workspace"}' | pnpm --filter @stepdoc/web storage:admin workspace:create
```

Use the returned workspace ID:

```powershell
'{"workspaceId":"<workspace-id>","name":"Private API client","scopes":["guides:read","guides:write"]}' | pnpm --filter @stepdoc/web storage:admin token:issue
pnpm --filter @stepdoc/web build
pnpm --filter @stepdoc/web start
```

The token is shown once and stored hashed. Supply it to an existing
`HttpAdapter` bearer provider or `Authorization: Bearer <token>` on
`http://localhost:3000/api/v1/`. This package does not bypass browser sign-in
or pair the extension through an administrative token.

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

The CLI applies only the CLI-generated `*_storage_v2.sql` migration. It uses a
transaction-scoped advisory lock and a SHA-256 migration receipt, and refuses
changed migration bytes. It does not apply the old Supabase bootstrap or alter
`public.guides`, `public.steps` or the v1 screenshot bucket.

The private `stepdoc_v2` schema is not a browser Data API schema. Every table
has RLS enabled. Each pooled application transaction sets bound, local workspace
or token context; commit/rollback clears it. Runtime grants allow only the
needed storage operations and token last-seen updates. Trigger functions use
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
origin-bound writes require that origin. Pairing remains disabled. JSON is
bounded to 1 MiB; images default to 16 MiB and can be reduced. Pool size is eight,
with connection/query/idle-transaction bounds. Remote Postgres connections
require certificate verification; use the operating environment's trusted CA
configuration for a private CA. Downgrade URL parameters are rejected.

## Automated qualification

```powershell
pnpm test:contract --target=node
pnpm verify
```

The Node contract command compiles the actual Next app, starts two production
Next processes and provisions an isolated `postgres:17.6-alpine` container on a
pinned loopback port. Docker and that local image must be available. No existing
database or unrelated container is used. Cleanup targets only the fixture-owned
processes/container; private state and diagnostics remain under ignored
`test-results/`. No credentials enter process arguments or diagnostics.

The same thirteen storage assertions used for PHP/Cloudflare run unchanged.
Seven extra native cases check permissions/RLS and pooled context, late SQL
rollback, concurrent upload cleanup, public-bucket/redirect/corruption rejection,
the actual private CLI, unchanged v1 data, and durability across actual Postgres
and Next restarts. Four Node unit cases cover TLS/configuration bounds,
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
