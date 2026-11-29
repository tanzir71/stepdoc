import { readFile } from 'node:fs/promises'
import { test, expect } from 'vitest'
import { guideSchema } from '@stepdoc/schema'
import { buildSite, assertSiteRedactions, type SiteAssets } from '../src/index'

const svg = 'data:image/svg+xml;base64,PHN2Zy8+'
const assets: SiteAssets = {
  fonts: {
    sans: 'data:font/woff2;base64,AA==',
    mono: 'data:font/woff2;base64,AA==',
  },
  icons: {
    search: svg,
    mobileSearch: svg,
    github: svg,
    print: svg,
    bot: svg,
    file: svg,
    copy: svg,
    prompt: svg,
    book: svg,
    check: svg,
    x: svg,
  },
}
function fixture() {
  return guideSchema.parse({
    schema: 'stepdoc/guide@1',
    id: 'smoke-guide',
    title: 'Guide </script><script>invalid()</script>',
    app: {
      name: 'Example',
      origin: 'https://user:password@example.com/?private=value',
    },
    collectionId: '../../assets',
    variables: [
      { name: 'field', kind: 'variable', example: 'private-example' },
    ],
    steps: [
      {
        id: 'one',
        index: 1,
        type: 'action',
        action: 'fill',
        title: 'Fill Field',
        value: { kind: 'variable', variable: 'field' },
        url: 'https://example.com/?private=value#secret',
        target: { role: 'textbox', name: 'Field', locators: [] },
        screenshot: {
          original: 'private-original',
          rendered: 'private-render',
          width: 1280,
          height: 800,
        },
      },
    ],
    version: 1,
    createdAt: '2026-11-30T00:00:00Z',
    updatedAt: '2026-11-30T00:00:00Z',
  })
}
test('public ZIP smoke: safe paths, canonical project prefix, portable raster and complete agent companions', async () => {
  const guide = fixture()
  const image = new Uint8Array(
    await readFile(
      new URL(
        '../../../apps/app/e2e/fixtures/editor-original.png',
        import.meta.url,
      ),
    ),
  )
  const result = await buildSite(
    [
      {
        guide,
        assets: { one: { rendered: { mime: 'image/png', data: image } } },
      },
    ],
    {
      title: 'Smoke documentation',
      baseUrl: 'https://example.com/project/docs/?private=value',
      assets,
    },
  )
  expect(result.zip().length).toBeGreaterThan(image.length)
  const path = result.index[0]!.json.replace('guide.json', '')
  const text = (name: string) => new TextDecoder().decode(result.files[name])
  for (const name of [
    'index.html',
    'guide.json',
    'guide.md',
    'replay.spec.ts',
    'SKILL.md',
    'img/step-1.png',
  ])
    expect(result.files[path + name]).toBeDefined()
  for (const name of [
    'index.html',
    'llms.txt',
    'llms-full.txt',
    'sitemap.xml',
    'robots.txt',
    'guides/index.json',
    '.nojekyll',
    'FONT-LICENSE.txt',
    'README.txt',
  ])
    expect(result.files[name]).toBeDefined()
  expect(
    Object.keys(result.files).every(
      (path) =>
        !path.includes('..') && !path.startsWith('/') && !path.includes('\\'),
    ),
  ).toBe(true)
  const exported = guideSchema.parse(JSON.parse(text(path + 'guide.json')))
  expect(exported.steps[0]!.value).toEqual({
    kind: 'variable',
    variable: 'field',
  })
  expect(exported.steps[0]!.screenshot?.original).toBeUndefined()
  expect(exported.variables[0]!.example).toBeUndefined()
  expect(exported.app!.origin).toBe('https://example.com/')
  expect(exported.steps[0]!.url).toBe('https://example.com/')
  const page = text(path + 'index.html')
  expect(page).toContain('data-sd-step="1"')
  expect(page).toContain('type="text/markdown" href="guide.md"')
  expect(page).toContain('"@type": "HowTo"')
  expect(page).toContain('https://example.com/project/docs/')
  expect(page).not.toContain('</script><script>invalid()')
  expect(text(path + 'replay.spec.ts')).toContain('STEPDOC_FIELD')
  const all = Object.entries(result.files)
    .filter(([path]) => !path.endsWith('.png'))
    .map(([, bytes]) => new TextDecoder().decode(bytes))
    .join('')
  for (const privateValue of [
    'private-example',
    'private-original',
    'private-render',
    '?private=value',
    'user:password',
  ])
    expect(all).not.toContain(privateValue)
  expect(guide.variables[0]!.example).toBe('private-example')
})

test('public redaction gate blocks open items and kept policy masks; malformed literals fail closed', () => {
  for (const [source, status] of [
    ['auto', 'open'],
    ['policy', 'open'],
    ['policy', 'kept'],
  ] as const) {
    const guide = fixture()
    guide.steps[0]!.redactions = [
      {
        kind: 'custom',
        source,
        status,
        rect: { x: 0, y: 0, width: 10, height: 10 },
      },
    ]
    expect(() => assertSiteRedactions(guide)).toThrow('redaction_open')
  }
  const guide = fixture()
  const invalid = {
    ...guide,
    steps: [
      {
        ...guide.steps[0]!,
        value: { kind: 'literal', literal: 'private-filled-value' },
      },
    ],
  }
  expect(() =>
    assertSiteRedactions(invalid as unknown as typeof guide),
  ).toThrow('invalid_site')
})
