import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { chromium } from '@playwright/test'
import { HttpAdapter } from '@stepdoc/storage/http'
import { nodeFixture } from './node-fixture'

const execute = promisify(execFile)
const root = fileURLToPath(new URL('../../', import.meta.url))
// Optional exact extracted deployment package; fixture services remain local.
const web = join(process.env.STEPDOC_MIGRATION_PACKAGE_ROOT ?? root, 'apps/web')
const require = createRequire(join(web, 'package.json'))
const fixtures = await nodeFixture()
const browser = await chromium.launch({ headless: true })
const assets = new Map<string, Buffer>()
const sourceKey = randomBytes(32).toString('hex')
let publicBucket = false,
  redirect = false,
  escaped = 0
const sourceCalls: string[] = []
const storage = createServer((request, response) => {
  const path = request.url ?? ''
  if (path === '/escaped') escaped++
  sourceCalls.push(path)
  if (
    request.method !== 'GET' ||
    request.headers.authorization !== 'Bearer ' + sourceKey ||
    request.headers.apikey !== sourceKey
  ) {
    response.writeHead(403).end()
    return
  }
  if (path === '/storage/v1/bucket/screenshots') {
    response.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        id: 'screenshots',
        name: 'screenshots',
        public: publicBucket,
      }),
    )
    return
  }
  if (redirect) {
    response.writeHead(307, { location: '/escaped' }).end()
    return
  }
  const bytes = assets.get(path)
  if (!bytes) {
    response.writeHead(404).end()
    return
  }
  response
    .writeHead(200, {
      'content-type': 'image/png',
      'content-length': bytes.length,
    })
    .end(bytes)
})
let adapter: HttpAdapter | undefined
try {
  await new Promise<void>((resolve) => storage.listen(0, '127.0.0.1', resolve))
  const address = storage.address()
  assert.ok(address && typeof address !== 'string')
  const page = await browser.newPage()
  const pictures = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 120
    canvas.height = 90
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = 'rgb(12,80,200)'
    ctx.fillRect(0, 0, 120, 90)
    ctx.fillStyle = 'rgb(220,20,20)'
    ctx.fillRect(10, 10, 20, 15)
    ctx.fillStyle = 'rgb(20,220,20)'
    ctx.fillRect(60, 10, 12, 12)
    const baked = document.createElement('canvas')
    baked.width = 100
    baked.height = 70
    baked.getContext('2d')!.drawImage(canvas, -5, -5)
    return {
      original: canvas.toDataURL().split(',')[1]!,
      rendered: baked.toDataURL().split(',')[1]!,
    }
  })
  const rolePassword = randomBytes(32).toString('hex')
  await fixtures.pool.query(
    `CREATE ROLE migration_reader LOGIN PASSWORD '${rolePassword}'`,
  )
  await fixtures.pool.query(
    'GRANT USAGE ON SCHEMA public TO migration_reader; GRANT SELECT ON public.guides,public.steps TO migration_reader',
  )
  await fixtures.pool.query(
    'ALTER TABLE public.guides ENABLE ROW LEVEL SECURITY; ALTER TABLE public.steps ENABLE ROW LEVEL SECURITY; CREATE POLICY migration_read_guides ON public.guides FOR SELECT TO migration_reader USING(true); CREATE POLICY migration_read_steps ON public.steps FOR SELECT TO migration_reader USING(true)',
  )
  const sourceUrl = new URL(fixtures.adminUrl)
  sourceUrl.username = 'migration_reader'
  sourceUrl.password = rolePassword
  const inputId = randomUUID(),
    bakedId = randomUUID(),
    textId = randomUUID(),
    badId = randomUUID(),
    missingId = randomUUID()
  const ids = [inputId, bakedId, textId, badId, missingId]
  const date = '2026-10-01T12:00:00.000Z'
  for (const [index, id] of ids.entries()) {
    await fixtures.pool.query(
      'INSERT INTO public.guides(id,title,description,is_public,created_at,updated_at,source_url) VALUES($1,$2,$3,true,$4,$4,$5)',
      [
        id,
        `Legacy ${index}`,
        'Preserved description',
        date,
        'https://old.invalid/app?private=URL_SENTINEL#secret',
      ],
    )
    const steps = index === 0 ? 2 : 1
    for (let position = 0; position < steps; position++) {
      const stepId = randomUUID(),
        textOnly = id === textId
      const input = !textOnly && position === 0
      const original =
        textOnly || id === bakedId
          ? null
          : `guides/${id}/${stepId}/original.webp`
      const rendered =
        textOnly || (index === 0 && position === 1)
          ? null
          : `guides/${id}/${stepId}/rendered.webp`
      if (id !== missingId) {
        if (original)
          assets.set(
            '/storage/v1/object/' + 'screenshots/' + original,
            Buffer.from(pictures.original, 'base64'),
          )
        if (rendered)
          assets.set(
            '/storage/v1/object/' + 'screenshots/' + rendered,
            Buffer.from(pictures.rendered, 'base64'),
          )
      }
      const meta = textOnly
        ? null
        : {
            event: input ? 'input' : 'click',
            tag: input ? 'input' : 'button',
            label: input ? 'Password' : 'Continue',
            inputType: input ? 'password' : 'button',
            value: 'VALUE_SENTINEL',
            innerText: input ? 'INNER_SENTINEL' : 'Continue',
            selector: input ? '[value="SELECTOR_SENTINEL"]' : '#continue',
            url: 'https://old.invalid/app?secret=URL_SENTINEL',
            ...(id === badId
              ? {}
              : { rect: { x: 10, y: 10, width: 20, height: 15 } }),
          }
      const edits = textOnly
        ? { blur: [], crop: null, annotations: [] }
        : {
            blur: [{ x: 60, y: 10, width: 12, height: 12 }],
            crop: { x: 5, y: 5, width: 100, height: 70 },
            annotations: [
              {
                type: 'rectangle',
                x: 75,
                y: 45,
                width: 10,
                height: 10,
                color: 'red',
              },
            ],
            ignored: 'EDITS_SENTINEL',
          }
      await fixtures.pool.query(
        'INSERT INTO public.steps(id,guide_id,position,type,text,page_url,screenshot_path,rendered_path,click,element_meta,edits,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
        [
          stepId,
          id,
          position,
          textOnly ? 'manual' : 'action',
          input ? 'Type TEXT_SENTINEL' : 'Continue',
          'https://old.invalid/app?secret=URL_SENTINEL',
          original,
          rendered,
          input || textOnly ? null : { x: 85, y: 55, radius: 8 },
          meta,
          edits,
          date,
        ],
      )
    }
  }
  const snapshot = async () =>
    JSON.stringify([
      (await fixtures.pool.query('SELECT * FROM public.guides ORDER BY id'))
        .rows,
      (await fixtures.pool.query('SELECT * FROM public.steps ORDER BY id'))
        .rows,
    ])
  const before = await snapshot()
  const sourceBytes = [...assets.entries()].map(([path, bytes]) => [
    path,
    bytes.toString('base64'),
  ])
  const cacheBefore = (await readdir(tmpdir()))
    .filter((name) => name.startsWith('stepdoc-v1-migration-'))
    .sort()
  const config = {
    source: {
      databaseUrl: sourceUrl.href,
      storageUrl: `http://127.0.0.1:${address.port}`,
      storageKey: sourceKey,
      bucket: 'screenshots',
      devicePixelRatio: 1,
    },
    target: { server: fixtures.server.api, token: fixtures.capture.token },
    guideIds: [inputId, bakedId, textId],
  }
  type Report = {
    schema: string
    checkOnly: boolean
    results: { id: string; status: string; code?: string }[]
  }
  async function run(
    value = config,
    check = false,
  ): Promise<{ report: Report; status: number }> {
    const path = join(fixtures.directory, 'migration.private.json')
    await writeFile(path, JSON.stringify(value), { mode: 0o600 })
    let stdout = '',
      stderr = '',
      status = 0
    try {
      const result = await execute(
        process.execPath,
        [
          require.resolve('tsx/cli'),
          'scripts/migrate-v1.ts',
          '--config',
          path,
          ...(check ? ['--check'] : []),
        ],
        { cwd: web, windowsHide: true, timeout: 180000, maxBuffer: 65536 },
      )
      stdout = result.stdout
      stderr = result.stderr
    } catch (error) {
      const result = error as {
        stdout?: string
        stderr?: string
        code?: number
      }
      stdout = result.stdout ?? ''
      stderr = result.stderr ?? ''
      status = result.code ?? 1
    }
    assert.ok(
      ![
        sourceKey,
        rolePassword,
        fixtures.capture.token,
        'VALUE_SENTINEL',
        'TEXT_SENTINEL',
        'INNER_SENTINEL',
        'URL_SENTINEL',
      ].some((marker) => (stdout + stderr).includes(marker)),
      'CLI output contains no private material',
    )
    assert.ok(
      stdout.startsWith('{'),
      'CLI returns a structured report: ' + stderr.slice(0, 250),
    )
    return { report: JSON.parse(stdout) as Report, status }
  }
  const checked = await run(config, true)
  assert.equal(
    checked.status,
    0,
    checked.report.results.map((item) => item.code ?? item.status).join(', '),
  )
  assert.ok(checked.report.results.every((item) => item.status === 'checked'))
  assert.equal(
    (await fixtures.inspect('SELECT count(*) AS n FROM guides'))[0]?.n,
    0,
  )
  assert.equal(
    (await fixtures.inspect('SELECT count(*) AS n FROM capture_uploads'))[0]?.n,
    0,
  )
  console.log(
    'PASS local browser preparation and check-only without target writes',
  )
  const imported = await run()
  assert.equal(imported.status, 0)
  assert.ok(imported.report.results.every((item) => item.status === 'imported'))
  adapter = await HttpAdapter.open(fixtures.server.api, {
    auth: { kind: 'bearer', token: () => fixtures.owner.token },
  })
  const guide = await adapter.getGuide(inputId)
  assert.equal(guide.status, 'draft')
  assert.equal(guide.publish?.isPublic, false)
  assert.equal(guide.publish?.publicId, undefined)
  assert.equal(guide.steps[0]?.action, 'fill')
  assert.equal(guide.steps[0]?.value?.kind, 'secret')
  assert.equal(guide.steps[0]?.target?.name, 'Password')
  assert.equal(guide.steps[0]?.title, 'Fill field')
  assert.equal(guide.createdAt, date)
  assert.equal(guide.steps[0]?.screenshot?.width, 100)
  assert.equal(guide.steps[0]?.screenshot?.height, 70)
  assert.ok(
    ![
      'VALUE_SENTINEL',
      'TEXT_SENTINEL',
      'INNER_SENTINEL',
      'URL_SENTINEL',
      'SELECTOR_SENTINEL',
      'EDITS_SENTINEL',
      'screenshots/',
    ].some((marker) => JSON.stringify(guide).includes(marker)),
  )
  const baked = await adapter.getGuide(bakedId)
  assert.equal(baked.steps[0]?.edits?.crop, null)
  assert.equal(baked.steps[0]?.edits?.annotations?.length, 0)
  for (const [record, point] of [
    [guide, { x: 15, y: 15 }],
    [baked, { x: 10, y: 10 }],
  ] as const) {
    for (const step of record.steps) {
      for (const kind of ['original', 'rendered'] as const) {
        const key = step.screenshot?.[kind]
        assert.ok(key)
        const image: Blob = await adapter.getBlob(key)
        const bytes: string = Buffer.from(await image.arrayBuffer()).toString(
          'base64',
        )
        const pixels: { masked: number[]; blue: number[] } =
          await page.evaluate(
            async ({ bytes, point, rendered, baked }) => {
              const image = await createImageBitmap(
                new Blob(
                  [Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))],
                  {
                    type: 'image/png',
                  },
                ),
              )
              const canvas = new OffscreenCanvas(image.width, image.height),
                ctx = canvas.getContext('2d')!
              ctx.drawImage(image, 0, 0)
              image.close()
              const x = point.x - (rendered && !baked ? 5 : 0),
                y = point.y - (rendered && !baked ? 5 : 0)
              return {
                masked: [...ctx.getImageData(x, y, 1, 1).data],
                blue: [...ctx.getImageData(2, 40, 1, 1).data],
              }
            },
            {
              bytes,
              point,
              rendered: kind === 'rendered',
              baked: record.id === bakedId,
            },
          )
        assert.ok(
          pixels.masked.slice(0, 3).join(',') !== '220,20,20',
          'input pixels masked in both stored roles',
        )
        assert.equal(pixels.blue.slice(0, 3).join(','), '12,80,200')
      }
    }
  }
  console.log(
    'PASS private drafts, safe metadata, real cropped pixels and rendered-only fallback',
  )
  await adapter.saveGuide({ ...guide, title: 'Edited in v2' }, guide.version)
  const repeated = await run()
  assert.equal(repeated.status, 0)
  assert.ok(
    repeated.report.results.every((item) => item.status === 'preserved'),
  )
  assert.equal((await adapter.getGuide(inputId)).title, 'Edited in v2')
  assert.equal((await adapter.getGuide(inputId)).version, 2)
  assert.equal(
    (await fixtures.inspect('SELECT count(*) AS n FROM guides'))[0]?.n,
    3,
  )
  await fixtures.pool.query('UPDATE public.guides SET title=$2 WHERE id=$1', [
    inputId,
    'Source changed',
  ])
  const conflict = await run({ ...config, guideIds: [inputId] })
  assert.equal(conflict.status, 1)
  assert.equal(conflict.report.results[0]?.code, 'target_conflict')
  assert.equal((await adapter.getGuide(inputId)).title, 'Edited in v2')
  await fixtures.pool.query('UPDATE public.guides SET title=$2 WHERE id=$1', [
    inputId,
    'Legacy 0',
  ])
  const failed = await run({ ...config, guideIds: [badId, missingId] })
  assert.equal(failed.status, 1)
  assert.equal(failed.report.results[0]?.code, 'source_input_rect_missing')
  assert.equal(failed.report.results[1]?.code, 'source_image_missing')
  await fixtures.pool.query(
    "UPDATE public.steps SET element_meta=jsonb_set(element_meta,'{rect}',$2::jsonb) WHERE guide_id=$1",
    [badId, JSON.stringify({ x: 10, y: 10, width: 0, height: 15 })],
  )
  const emptyMask = await run({ ...config, guideIds: [badId] }, true)
  assert.equal(emptyMask.status, 1)
  assert.equal(emptyMask.report.results[0]?.code, 'source_input_rect_missing')
  await fixtures.pool.query(
    "UPDATE public.steps SET element_meta=jsonb_set(element_meta,'{rect}',$2::jsonb) WHERE guide_id=$1",
    [badId, JSON.stringify({ x: 2000, y: 10, width: 20, height: 15 })],
  )
  const outsideMask = await run({ ...config, guideIds: [badId] }, true)
  assert.equal(outsideMask.status, 1)
  assert.equal(outsideMask.report.results[0]?.code, 'source_image_invalid')
  await fixtures.pool.query(
    "UPDATE public.steps SET element_meta=element_meta-'rect' WHERE guide_id=$1",
    [badId],
  )
  assert.equal(
    (await fixtures.inspect('SELECT count(*) AS n FROM guides'))[0]?.n,
    3,
  )
  publicBucket = true
  const exposed = await run({ ...config, guideIds: [bakedId] }, true)
  assert.equal(exposed.status, 1)
  publicBucket = false
  redirect = true
  const redirected = await run({ ...config, guideIds: [bakedId] }, true)
  assert.equal(redirected.status, 1)
  assert.equal(escaped, 0)
  assert.equal(await snapshot(), before)
  assert.deepEqual(
    [...assets.entries()].map(([path, bytes]) => [
      path,
      bytes.toString('base64'),
    ]),
    sourceBytes,
  )
  assert.deepEqual(
    (await readdir(tmpdir()))
      .filter((name) => name.startsWith('stepdoc-v1-migration-'))
      .sort(),
    cacheBefore,
  )
  assert.ok(sourceCalls.every((path) => path.startsWith('/storage/v1/')))
  console.log(
    'PASS reruns preserve editor revisions; changed source conflicts; missing masks/images fail closed; v1 unchanged',
  )
} finally {
  adapter?.close()
  storage.closeAllConnections()
  await new Promise<void>((resolve) => storage.close(() => resolve()))
  await browser.close()
  await fixtures.close()
}
