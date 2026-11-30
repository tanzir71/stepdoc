# Copy legacy Node v1 guides into v2

`storage:migrate-v1` is a local operator tool. It reads selected v1 Postgres rows
and private `screenshots` objects, prepares images in a separate local Chromium
client, and creates private drafts through the existing v2 capture API. It never
updates or deletes v1 rows/objects and never calls the legacy server renderer.
No migration HTTP endpoint, database schema change or guide@1 change is needed.

## Prepare

1. Back up the v1 database and screenshots bucket. Stop v1 edits/capture while
   copying: rows have a consistent snapshot per guide, but Storage objects and
   the whole batch are not part of that Postgres transaction.
2. Provision/start the [v2 Node target](STORAGE_V2.md), including its separate
   private bucket. Keep legacy mode private. The destination must advertise
   `node-postgres`; using a different installation or workspace needs its own
   explicit target URL/token.
3. On a trusted local workstation, extract the Node deployment source ZIP or
   use the repository. Install Node 22.12+, pinned pnpm dependencies (including
   development tools), and local Chromium:

   ```powershell
   pnpm install --frozen-lockfile
   pnpm --filter @stepdoc/web exec playwright install chromium
   ```

   No migration browser or image processing runs inside the HTTP server.
   Chromium uses an isolated temporary profile with all network access blocked.
   Database, Storage and capture credentials stay in the operator process.

4. Create a private JSON file **outside the repository, deployment directory and
   web root**. Restrict it to your OS account. Supply your own credentials; this
   template contains placeholders only:

   ```json
   {
     "source": {
       "databaseUrl": "postgresql://legacy_reader:YOUR_PASSWORD@YOUR_DATABASE/postgres?sslmode=verify-full",
       "storageUrl": "https://YOUR_PROJECT.supabase.co",
       "storageKey": "YOUR_PRIVATE_SOURCE_STORAGE_KEY",
       "bucket": "screenshots",
       "devicePixelRatio": 1
     },
     "target": {
       "server": "https://YOUR_NODE_HOST/tools/",
       "token": "YOUR_SCOPED_V2_TOKEN"
     },
     "guideIds": ["11111111-1111-4111-8111-111111111111"]
   }
   ```

   Prefer a source database login with `SELECT` on `public.guides` and
   `public.steps` only **and an existing SELECT policy allowing it to read those
   v1 rows**. The original v1 schema enables RLS without a general read policy,
   so a new login with table grants alone cannot read it. An existing private
   table-owner/administration login also works. The tool never changes policies
   or grants; every read runs in a repeatable-read, read-only transaction. Use private
   source Storage access that can inspect the bucket and download its objects.
   Source object access is GET-only, bounds response sizes, rejects redirects,
   and accepts only the selected guide/step's v1 raster paths. No signed or public
   image URLs are used. Remote services require HTTPS and verified Postgres TLS;
   plain HTTP/Postgres is allowed only on loopback for local fixtures.

   The destination token needs `guides:read` and `capture:write`. Keep the same
   token for retrying an interrupted batch: staged uploads are bound to its actor.
   Use the existing private administration/device tools to issue/revoke it.
   Tokens/keys are never command-line arguments or browser bundle inputs.

   **Set the original capture device's `devicePixelRatio` explicitly.** v1 did
   not retain it. This scales recorded input-field CSS rectangles; existing blur,
   crop, annotation and click coordinates already use image pixels. Run separate
   batches for captures with different ratios. Missing/zero-sized input rectangles
   fail the affected guide when it has images. Restore/review the legacy source
   rather than guessing mask positions. Text-only guides do not need image data.

## Check and copy

From the repository/extracted package root:

```powershell
pnpm --filter @stepdoc/web storage:migrate-v1 --config C:/private/stepdoc-migration.json --check
pnpm --filter @stepdoc/web storage:migrate-v1 --config C:/private/stepdoc-migration.json
```

No `.env.local`, `.dev.vars` or hosted account is discovered automatically.
`--check` reads/validates selected metadata and images, including real client
compositing and destination health, without creating uploads or guides. It does
not establish destination write permission or reserve IDs.

The JSON report contains only source IDs, statuses and fixed error codes.
Exit 0 means every selected guide completed; exit 1 means at least one failed or
startup was unavailable. Successful guides remain when another fails. A guide
is committed atomically by the existing capture API after its images are staged;
unfinished private staging expires under the target's normal cleanup rules.

## Result and retry behavior

- IDs, step order, ordinary instructions, description, creation/capture times,
  targets, supported locators and edit layers are retained. URLs lose credentials,
  query strings and fragments. Input steps use generic `Fill field` text and
  variable/secret references; unknown/value fields and input `innerText` are not
  selected from the source database. Value-attribute selectors are dropped.
- Every declared blur and every known input-field rectangle is solid-masked by
  the local browser before either destination image is encoded/uploaded. Known
  field masks apply conservatively across all images in that guide. Original
  sources are preferred; crop/annotations/click are composed once. Original-only
  captures also work. If only a rendered image is referenced, masks are translated
  to its cropped coordinates and baked layers are cleared to avoid applying them
  twice. A referenced but missing original fails instead of silently substituting
  a potentially different render.
- Only processed PNGs enter a bounded private temporary cache (16 MiB/image,
  512 MiB/guide); it is removed on normal completion/failure. Raw source pixels
  are kept in memory only. An OS/process crash can leave **masked** temporary
  files under the OS temp directory with the `stepdoc-v1-migration-` prefix.
- This reapplies recorded masks; it cannot discover unrecorded sensitive regions
  or infer missing DPR from legacy screenshots. Preserve your source backups and
  review migrated guides before sharing. Public v1 guides become **private v2
  drafts**; old public IDs/links are not recreated. Existing v1 links are untouched.
- A deterministic migration UUID binds sanitized metadata, source image hashes
  and DPR to the stable guide ID. Rerunning identical input opens the existing
  v2 guide, including later editor revisions. It creates no extra guide/version.
  Changed source or an unrelated destination guide yields `target_conflict` and
  never overwrites the destination. No automatic rename, merge or source deletion.
- Select 1–1,000 unique guide IDs per batch, up to 500 steps/guide and 2 MiB of
  projected metadata. Empty/invalid guides, missing/corrupt/private-bucket failures
  and ambiguous masks fail explicitly; remaining selected guides still run.

The focused smoke command below uses native isolated Postgres, private local
Storage fixtures, the production Next target and local Chromium. It tests the
actual CLI with no live Supabase/AI/hosting account:

```powershell
pnpm --filter @stepdoc/web exec tsx ../../tests/contract/node-migration.smoke.ts
```

The repository's compiled Next build must exist for that fixture. This is smoke
coverage, not full M14 parity or a production migration qualification. Keep the
legacy pages until the remaining API/client parity work is complete.
