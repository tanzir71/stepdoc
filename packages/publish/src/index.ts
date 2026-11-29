import { guideSchema, type Guide, type GuideInput } from '@stepdoc/schema'
import {
  ARCHIVE_LIMITS,
  portableAssets,
  zipFiles,
  type GuideAssets,
} from '@stepdoc/core/export/archive'
import {
  cleanPageUrl,
  escapeHtml as html,
  escapeMarkdown as md,
  expectationText,
  imageAlt,
  json,
  prepareExport,
  targetText,
  valueText,
} from '@stepdoc/core/export/common'
import { exportGuideJson } from '@stepdoc/core/export/json'
import { exportMarkdown } from '@stepdoc/core/export/markdown'
import { exportPlaywright } from '@stepdoc/core/export/playwright'
import { exportSkill } from '@stepdoc/core/export/skill'
import { howTo } from '@stepdoc/core/export/json-ld'
import { siteStyles } from './styles'
import { viewerScript } from './viewer'
import fontLicense from '../../ui/assets/fonts/OFL.txt?raw'

export const SITE_LIMITS = Object.freeze({
  guides: 100,
  llmsBytes: 9900,
  fullTextBytes: 32 * 1024,
})
export class SiteExportError extends Error {
  readonly status: number
  constructor(
    public readonly code:
      | 'redaction_open'
      | 'invalid_site'
      | 'site_limit'
      | 'source_changed',
  ) {
    super(`Site export failed: ${code}`)
    this.name = 'SiteExportError'
    this.status = code === 'redaction_open' ? 423 : 400
  }
}
export interface SiteAssets {
  fonts: { sans: string; mono: string }
  icons: Record<
    | 'search'
    | 'mobileSearch'
    | 'github'
    | 'print'
    | 'bot'
    | 'file'
    | 'copy'
    | 'prompt'
    | 'book'
    | 'check'
    | 'x',
    string
  >
}
export interface SiteGuide {
  guide: GuideInput
  assets: GuideAssets
}
export interface SiteOptions {
  title: string
  /** Optional final public directory URL. Never fetched; enables canonical URLs and sitemap. */
  baseUrl?: string
  assets: SiteAssets
}
interface Entry {
  guide: Guide
  path: string
  collection: string
  images: Record<string, string>
}
const encode = (text: string) => new TextEncoder().encode(text)
const oneLine = (text: string) =>
  text.replace(/[\r\n\u0000-\u001f]/g, ' ').trim()
function slug(text: string, max: number) {
  return (
    text
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, max)
      .replace(/-+$/, '') || 'guides'
  )
}
async function digest(text: string) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encode(text)))
}
async function suffix(text: string) {
  return Array.from(await digest(text), (byte) =>
    byte.toString(16).padStart(2, '0'),
  )
    .join('')
    .slice(0, 8)
}
/** This public-target gate is stricter than private document downloads. */
export function assertSiteRedactions(input: GuideInput) {
  const parsed = guideSchema.safeParse(input)
  if (!parsed.success) throw new SiteExportError('invalid_site')
  const guide = parsed.data
  if (
    guide.steps.some((step) =>
      step.redactions.some(
        (item) =>
          item.status === 'open' ||
          (item.source === 'policy' && item.status !== 'applied'),
      ),
    )
  )
    throw new SiteExportError('redaction_open')
}
const iconSizes: Record<keyof SiteAssets['icons'], number> = {
  search: 14,
  mobileSearch: 18,
  github: 18,
  print: 14,
  bot: 16,
  file: 14,
  copy: 14,
  prompt: 14,
  book: 16,
  check: 14,
  x: 14,
}
function icon(assets: SiteAssets, name: keyof SiteAssets['icons']) {
  const size = iconSizes[name]
  return `<img class="icon" src="${assets.icons[name]}" alt="" width="${size}" height="${size}">`
}
function copy(assets: SiteAssets, source: string, label: string) {
  return `<button type="button" class="copy-button" data-sd="site-copy" data-site-copy="${html(source)}" aria-label="${html(label)}">${icon(assets, 'copy')}</button>`
}
function code(
  assets: SiteAssets,
  id: string,
  name: string,
  source: string,
  href: string | null = name,
) {
  return `<section class="code-card" aria-label="${html(name)}"><div class="code-header">${icon(assets, 'file')}${href ? `<a href="${html(href)}" download>${html(name)}</a>` : `<span>${html(name)}</span>`}${copy(assets, id, `Copy ${name}`)}</div><pre tabindex="0" aria-label="${html(name)} source" id="${html(id)}">${html(source)}</pre></section>`
}
function header(options: SiteOptions, root: string) {
  return `<a class="skip" href="#main">Skip to content</a><header class="site-header"><a class="brand" data-sd="site-home" href="${root}index.html"><span class="brand-mark" aria-hidden="true">${html(Array.from(options.title)[0] ?? 'S')}</span><span>${html(options.title)}</span></a><nav class="header-links" aria-label="Site"><a class="desktop-link" href="${root}index.html#collections">Collections</a><a class="search-link" data-sd="site-search-open" href="${root}index.html#search" aria-label="Search guides"><span class="search-desktop">${icon(options.assets, 'search')} Search</span><span class="search-mobile">${icon(options.assets, 'mobileSearch')}</span></a><a class="mono desktop-link" href="${root}llms.txt">llms.txt</a><a class="desktop-link" href="https://github.com/tanzir71/stepdoc" aria-label="StepDoc source on GitHub">${icon(options.assets, 'github')}</a></nav></header>`
}
function footer(root: string, sitemap: boolean) {
  return `<p class="live-status" role="status" aria-live="polite" data-sd="site-feedback"></p><footer class="site-footer"><a href="https://github.com/tanzir71/stepdoc">Published with StepDoc · open source</a><nav aria-label="Machine-readable files"><a href="${root}guides/index.json">Guide index</a><a href="${root}llms.txt">llms.txt</a>${sitemap ? `<a href="${root}sitemap.xml">sitemap.xml</a>` : ''}</nav></footer>`
}
async function documentPage(
  options: SiteOptions,
  title: string,
  body: string,
  ld?: unknown,
  canonical?: string,
  locale = 'en',
) {
  const hash = btoa(String.fromCharCode(...(await digest(viewerScript))))
  const fonts = `@font-face{font-family:Geist;src:url(${options.assets.fonts.sans}) format('woff2');font-weight:100 900;font-display:swap}@font-face{font-family:'Geist Mono';src:url(${options.assets.fonts.mono}) format('woff2');font-weight:100 900;font-display:swap}`
  return `<!doctype html><html lang="${html(locale)}" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="generator" content="StepDoc"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data: file:; font-src data:; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'; connect-src 'none'"><title>${html(title)}</title>${canonical ? `<link rel="canonical" href="${html(canonical)}">` : ''}${ld ? '<link rel="alternate" type="application/json" href="guide.json"><link rel="alternate" type="text/markdown" href="guide.md">' : ''}<style>${fonts}${siteStyles}</style>${ld ? `<script type="application/ld+json">${json(ld)}</script>` : ''}</head><body data-view="guide">${body}<script>${viewerScript}</script></body></html>\n`
}
function agentCard(guide: Guide, assets: SiteAssets) {
  const names = ['guide.json', 'guide.md', 'replay.spec.ts', 'SKILL.md']
  return `<section class="card agent-card" aria-label="For agents"><h2>${icon(assets, 'bot')}For agents</h2><p>The same steps as a replay contract: targets, expected results, and variable references.</p>${names.map((name, i) => `<div class="agent-file">${icon(assets, 'file')}<a data-sd="site-download-${i}" href="${name}" download>${name}</a></div>`).join('')}<button type="button" class="button" data-sd="site-copy-prompt" data-site-copy="agent-prompt">${icon(assets, 'prompt')}Copy agent prompt</button><pre class="prompt-text" id="agent-prompt">${html(`Read SKILL.md and guide.json for “${guide.title}”. Supply variables and secrets at runtime. Check preconditions and expected results; stop on ambiguity or a manual step.`)}</pre></section>`
}
function steps(guide: Guide) {
  return `<ol class="steps" aria-label="Steps">${guide.steps
    .map(
      (step) =>
        `<li class="step" id="step-${step.index}" data-sd-step="${step.index}"><span class="step-number" aria-hidden="true">${step.index}</span><div class="step-body"><h2>${html(step.title)}</h2>${step.description ? `<p>${html(step.description)}</p>` : ''}${step.url ? `<a class="page-url${step.type === 'navigate' || step.action === 'navigate' ? '' : ' action-url'}" href="${html(step.url)}" rel="noreferrer">${html(step.url)}</a>` : ''}<div class="target-details">${step.action ? `<p>Action: ${step.action}</p>` : ''}${step.target ? `<p>Target: ${html(targetText(step))}</p>` : ''}${valueText(step) ? `<p>Value: ${html(valueText(step)!)}</p>` : ''}${expectationText(
          step,
        )
          .map((text) => `<p>Expected: ${html(text)}</p>`)
          .join(
            '',
          )}</div>${step.screenshot ? `<figure><img src="${html(step.screenshot.rendered)}" alt="${html(imageAlt(step))}" width="${step.screenshot.width}" height="${step.screenshot.height}"><figcaption>${html(imageAlt(step))}</figcaption></figure>` : ''}${step.notes ? `<p>Note: ${html(step.notes)}</p>` : ''}</div></li>`,
    )
    .join('')}</ol>`
}
function guideBody(
  options: SiteOptions,
  entry: Entry,
  entries: Entry[],
  root: string,
) {
  const { guide, collection } = entry
  const { assets } = options
  const jsonText = exportGuideJson(guide, { images: entry.images })
  const markdown = exportMarkdown(guide, { images: entry.images })
  const replay = exportPlaywright(guide, { images: entry.images })
  const requirement = `<section class="card requirements" aria-label="Before you start"><h2>Before you start</h2><ul>${(guide.preconditions.length ? guide.preconditions : ['No preconditions specified.']).map((text) => `<li>${html(text)}</li>`).join('')}</ul>${guide.variables.length ? `<dl class="variables">${guide.variables.map((variable) => `<dt>${html(variable.name)} (${variable.kind})</dt><dd>${html(variable.description ?? variable.type)}</dd>`).join('')}</dl>` : ''}</section>`
  const nav = `<nav class="view-nav" aria-label="Guide views">${[
    ['guide', 'Guide'],
    ['text', 'Text'],
    ['json', 'JSON'],
    ['md', 'Markdown'],
    ['playwright', 'Playwright'],
  ]
    .map(
      ([view, label]) =>
        `<a data-sd="site-view-${view}" data-site-view="${view}" href="?view=${view}"${view === 'guide' ? ' aria-current="page"' : ''}>${label}</a>`,
    )
    .join('')}</nav>`
  const outline = `banner\n  link ${options.title}\nmain\n  article\n    heading ${guide.title} [level=1]\n    list Steps (${guide.steps.length})\n${guide.steps.map((step) => `      listitem #step-${step.index} [data-sd-step=${step.index}]\n        heading ${step.title} [level=2]`).join('\n')}\ncomplementary For agents\n  link guide.json\n  link replay.spec.ts`
  return `${header(options, root)}<div class="layout"><nav class="collection-nav" aria-label="Collection guides"><h2 class="eyebrow">${html(collection)}</h2>${entries
    .filter((item) => item.collection === collection)
    .map(
      (item) =>
        `<a data-sd="site-guide-open" href="${root}${item.path}index.html"${item === entry ? ' aria-current="page"' : ''}>${html(item.guide.title)}</a>`,
    )
    .join(
      '',
    )}</nav><main id="main" class="guide-article"><article class="guide-article"><header class="guide-heading"><p class="breadcrumb">${html(collection)}${guide.app?.name ? ` / ${html(guide.app.name)}` : ''}</p><h1>${html(guide.title)}</h1><div class="metadata"><span class="badge">${guide.steps.length} steps</span><span class="updated">Updated ${html(guide.updatedAt.slice(0, 10))}</span><span class="badge agent">Replay ${html(guide.verification?.status ?? 'never-run')}</span></div></header><div class="view-row">${nav}<button type="button" class="button" data-sd="site-print">${icon(assets, 'print')}Print / PDF</button></div>${guide.description ? `<p class="description" data-site-panel="guide text">${html(guide.description)}</p>` : ''}<section data-site-panel="guide text" class="guide-article">${requirement}${steps(guide)}</section><div class="code-grid" data-site-panel="json playwright" hidden>${code(assets, 'guide-json', 'guide.json', jsonText)}${code(assets, 'guide-replay', 'replay.spec.ts', replay)}</div><div data-site-panel="md" hidden>${code(assets, 'guide-markdown', 'guide.md', markdown)}</div></article></main><aside class="rail" aria-label="Guide resources"><section class="card toc-card" data-site-panel="guide"><h2>On this page</h2><ol class="toc">${guide.steps.map((step) => `<li><a href="#step-${step.index}"><span>${String(step.index).padStart(2, '0')}</span>${html(step.title)}</a></li>`).join('')}</ol></section><section data-site-panel="text" hidden><h2>What a browser agent sees</h2><p>Agents read the accessibility tree. This semantic outline describes the guide structure; it is not a recorded browser snapshot.</p>${code(assets, 'semantic-outline', 'Semantic outline', outline, null)}</section>${agentCard(guide, assets)}<section class="card source-metadata" aria-label="Guide metadata"><p>App: ${html(guide.app?.name ?? 'Not specified')}</p><p>Captured: ${html(guide.capturedAt ?? guide.createdAt)}</p><p>Verified: ${html(guide.verification?.status ?? 'never-run')}${guide.verification?.at ? ` · ${html(guide.verification.at)}` : ''}</p><p>Schema: ${guide.schema}</p></section></aside></div>${footer(root, !!options.baseUrl)}`
}

/** Public, read-only artifacts only: no settings, credentials, history or source pixels. */
export async function buildSite(
  inputs: readonly SiteGuide[],
  options: SiteOptions,
) {
  if (!inputs.length || inputs.length > SITE_LIMITS.guides)
    throw new SiteExportError('site_limit')
  if (!options.title.trim() || Array.from(options.title).length > 120)
    throw new SiteExportError('invalid_site')
  if (
    !Object.values(options.assets.fonts).every((value) =>
      /^data:font\/woff2;base64,[a-z0-9+/]+={0,2}$/i.test(value),
    ) ||
    !Object.keys(iconSizes).every((key) =>
      /^data:image\/svg\+xml;base64,[a-z0-9+/]+={0,2}$/i.test(
        options.assets.icons[key as keyof SiteAssets['icons']],
      ),
    )
  )
    throw new SiteExportError('invalid_site')
  let base: string | undefined
  if (options.baseUrl) {
    base = cleanPageUrl(options.baseUrl) ?? undefined
    if (!base) throw new SiteExportError('invalid_site')
    if (!base.endsWith('/')) base += '/'
  }
  const settings = { ...options, baseUrl: base }
  const files: Record<string, Uint8Array> = Object.create(null)
  let totalBytes = 0
  let totalMetadata = 0
  let count = 0
  const add = (path: string, value: string | Uint8Array) => {
    if (Object.hasOwn(files, path)) throw new SiteExportError('invalid_site')
    const bytes = typeof value === 'string' ? encode(value) : value
    totalBytes += bytes.length
    if (++count > ARCHIVE_LIMITS.entries || totalBytes > ARCHIVE_LIMITS.bytes)
      throw new SiteExportError('site_limit')
    files[path] = bytes
  }
  const entries: Entry[] = []
  const ids = new Set<string>()
  for (const input of inputs) {
    assertSiteRedactions(input.guide)
    totalMetadata += encode(JSON.stringify(input.guide)).length
    if (totalMetadata > ARCHIVE_LIMITS.metadata)
      throw new SiteExportError('site_limit')
    const {
      guide,
      paths,
      files: images,
    } = portableAssets(input.guide, input.assets)
    if (ids.has(guide.id)) throw new SiteExportError('invalid_site')
    ids.add(guide.id)
    for (const variable of guide.variables) delete variable.example
    delete guide.publish
    const collection = oneLine(guide.collectionId ?? 'Guides') || 'Guides'
    const path = `c-${slug(collection, 16)}-${await suffix(collection)}/${slug(guide.id, 24)}-${await suffix(guide.id)}/`
    const entry = { guide, path, collection, images: paths }
    entries.push(entry)
    for (const [name, bytes] of Object.entries(images)) add(path + name, bytes)
  }
  entries.sort((a, b) => a.path.localeCompare(b.path, 'en'))
  const index = entries.map(({ guide, path, collection }) => ({
    id: guide.id,
    title: guide.title,
    description: guide.description,
    collection,
    url: `${path}index.html`,
    json: `${path}guide.json`,
    markdown: `${path}guide.md`,
    replay: `${path}replay.spec.ts`,
    skill: `${path}SKILL.md`,
    steps: guide.steps.length,
    updatedAt: guide.updatedAt,
    verification: guide.verification?.status ?? 'never-run',
    schema: guide.schema,
  }))
  for (const entry of entries) {
    const { guide, path, images } = entry
    const canonicalUrl = base ? new URL(path, base).href : undefined
    const exportOptions = { images, canonicalUrl }
    add(path + 'guide.json', exportGuideJson(guide, exportOptions))
    add(path + 'guide.md', exportMarkdown(guide, exportOptions))
    add(path + 'replay.spec.ts', exportPlaywright(guide, exportOptions))
    add(path + 'SKILL.md', exportSkill(guide, exportOptions))
    add(
      path + 'index.html',
      await documentPage(
        settings,
        guide.title,
        guideBody(settings, entry, entries, '../../'),
        howTo(prepareExport(guide, exportOptions)),
        canonicalUrl,
        guide.locale,
      ),
    )
  }
  let llms = ''
  for (const width of [120, 60, 24, 8]) {
    llms = `# ${md(oneLine(options.title))}\n\n> Step-by-step guides published with StepDoc.\n\n[Complete JSON index](guides/index.json)\n\n## Guides\n${entries.map((entry) => `- [${md(oneLine(entry.guide.title).slice(0, width))}](${entry.path}guide.md)`).join('\n')}\n`
    if (encode(llms).length < SITE_LIMITS.llmsBytes) break
  }
  if (encode(llms).length >= SITE_LIMITS.llmsBytes)
    throw new SiteExportError('site_limit')
  add('llms.txt', llms)
  const full = entries
    .map((entry) =>
      exportMarkdown(entry.guide, {
        images: Object.fromEntries(
          Object.entries(entry.images).map(([id, path]) => [
            id,
            entry.path + path,
          ]),
        ),
      }),
    )
    .join('\n\n---\n\n')
  if (entries.length <= 20 && encode(full).length <= SITE_LIMITS.fullTextBytes)
    add('llms-full.txt', full)
  add('guides/index.json', json(index) + '\n')
  if (base)
    add(
      'sitemap.xml',
      `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${html(base + 'index.html')}</loc></url>${entries.map((entry) => `<url><loc>${html(new URL(entry.path, base).href)}</loc><lastmod>${html(entry.guide.updatedAt)}</lastmod></url>`).join('')}</urlset>\n`,
    )
  add(
    'robots.txt',
    `User-agent: *\nAllow: /\n${base ? `Sitemap: ${base}sitemap.xml\n` : ''}`,
  )
  add('.nojekyll', '')
  add('FONT-LICENSE.txt', fontLicense)
  const collections = [...new Set(entries.map((entry) => entry.collection))]
  const cards = collections
    .map(
      (collection, i) =>
        `<section class="card collection-card" data-site-collection id="collection-${i}" aria-label="${html(collection)}"><h2>${icon(options.assets, 'book')}${html(collection)}<span class="badge">${entries.filter((entry) => entry.collection === collection).length} guides</span></h2><ul>${entries
          .filter((entry) => entry.collection === collection)
          .map(
            (entry) =>
              `<li data-site-search="${html([entry.guide.title, entry.guide.description, collection, ...entry.guide.steps.map((step) => step.title + ' ' + step.description)].join(' ').toLocaleLowerCase())}"><a data-sd="site-guide-open" href="${entry.path}index.html"><span class="guide-label">${html(entry.guide.title)}</span><span class="guide-count">${entry.guide.steps.length} steps</span><span class="guide-status" aria-label="Replay ${html(entry.guide.verification?.status ?? 'never-run')}">${icon(options.assets, entry.guide.verification?.status === 'passed' ? 'check' : 'x')}</span></a></li>`,
          )
          .join('')}</ul></section>`,
    )
    .join('')
  const body = `${header(settings, '')}<main class="library" id="main"><header class="library-intro"><h1>${html(options.title)}</h1><p class="description">${entries.length} guides in ${collections.length} collections. Every guide includes Markdown, JSON and a Playwright spec for people, scripts and agents.</p><label class="search-box" id="search">${icon(options.assets, 'search')}<input type="search" data-sd="site-search" aria-label="Search guides and steps" placeholder="Search guides and steps"><kbd>/</kbd></label></header><div class="collection-grid" id="collections">${cards}</div><p data-sd="site-empty" hidden>No guides match. Clear the search to show all guides.</p><section class="discovery" aria-label="Agent discovery"><aside><h2>For agents and scripts</h2><p>Start with llms.txt for guide links, then read the full Markdown or JSON contract. Supply secret values at runtime.</p><nav class="discovery-links" aria-label="Discovery files"><a class="badge agent" href="llms.txt">llms.txt</a>${base ? '<a class="badge" href="sitemap.xml">sitemap.xml</a>' : ''}<a class="badge" href="guides/index.json">guides/index.json</a></nav></aside>${code(options.assets, 'site-llms', 'llms.txt', llms)}</section></main>${footer('', !!base)}`
  add(
    'index.html',
    await documentPage(settings, options.title, body, undefined, base),
  )
  add(
    'README.txt',
    `StepDoc documentation site\n\nExtract the entire ZIP and open index.html, or upload its contents to any static host. Keep the directory structure. All images, fonts, icons and view data are included; no backend or remote scripts are required. Search and view switching use local JavaScript; guide reading and companion downloads also work without JavaScript.\n\n${base ? `Public base URL: ${base}\nSitemap and canonical links use this URL. Re-export if it changes.` : 'No public base URL was supplied. Canonical links and sitemap.xml are omitted. To generate them, download the site again with its final public directory URL.'}\n\nThis is a public read-only copy, not a workspace backup. It does not include credentials, settings, original screenshots or history. Downloading does not deploy the site or change the stored guide.\n\nReplay requires local Playwright and runtime environment variables. Manual or incomplete steps stop replay explicitly. Verification status reports the saved guide; exporting does not execute or verify it. Clipboard support depends on the browser and secure-context rules; text selection and downloads remain available.\n\nFonts: Geist and Geist Mono, SIL Open Font License; see FONT-LICENSE.txt.\n`,
  )
  return { files, index, zip: () => zipFiles(files) }
}
