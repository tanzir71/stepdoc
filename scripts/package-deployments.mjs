import { writeArtifact as writeFile } from './release/archive.mjs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildPhp } from '../servers/php/scripts/build.mjs'
import { buildWorker } from '../servers/worker/scripts/build.mjs'
import {
  collect,
  encode,
  hash,
  json,
  unzip,
  workspace,
  zip,
} from './release/archive.mjs'

const out = join(workspace, 'site/downloads')
const app = join(workspace, 'apps/app/dist')
const read = (path) => readFile(join(workspace, path))
const version = JSON.parse(await read('apps/extension/package.json')).version
const font = (await read('packages/ui/assets/fonts/GeistSans.woff2')).toString(
  'base64',
)
const tokens = (await read('packages/ui/tokens.css')).toString('utf8')
const keyPage = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="Create a private StepDoc PHP installation key in your browser."><title>StepDoc · Private PHP setup key</title><style>${tokens}@font-face{font-family:Geist;src:url(data:font/woff2;base64,${font}) format('woff2')}body{margin:0;background:var(--sd-bg-canvas);color:var(--sd-text-primary);font:var(--sd-type-body-m)}header,main,footer{max-width:620px;margin:auto;padding:24px}main{background:var(--sd-bg-surface);border-radius:var(--sd-radius-lg)}h1{font:var(--sd-type-heading-l)}button,input{font:inherit}button{background:var(--sd-accent-solid);color:var(--sd-text-on-accent);border:0;border-radius:var(--sd-radius-md);padding:10px 16px;cursor:pointer}input{box-sizing:border-box;width:100%;padding:12px;margin-block:8px}button:focus-visible,input:focus-visible,a:focus-visible{outline:2px solid var(--sd-accent-solid);outline-offset:3px}</style></head><body><header><nav aria-label="Setup"><a href="https://github.com/tanzir71/stepdoc">StepDoc</a></nav></header><main><h1>Create your private PHP setup key</h1><p>First <a href="../downloads/stepdoc-php.zip" download>download the PHP ZIP</a>. This page generates a different key for each installation entirely in your browser. It sends nothing to a server.</p><ol><li>Generate a key and save it privately.</li><li>Download <code>setup-key.sha256</code> and upload that file into the extracted <code>stepdoc/</code> folder, alongside <code>bootstrap.php</code>, outside the public document root.</li><li>Set the site's document root to <code>stepdoc/public</code>, use HTTPS, open <code>/setup</code>, and enter the private key shown below.</li></ol><button type="button" id="generate" data-sd="php-key-generate">Generate private key</button><section id="result" hidden><label for="key">Private setup key — save this before leaving</label><input id="key" data-sd="php-key-value" readonly autocomplete="off" spellcheck="false"><button type="button" id="download" data-sd="php-key-download">Download setup-key.sha256</button> <button type="button" id="clear" data-sd="php-key-clear">I saved it · clear key</button></section><p role="status" aria-live="polite" id="status"></p><noscript>JavaScript and a secure context are required for local key generation. Open this page on HTTPS/localhost, or open the included create-setup-key.html locally. No Node or build tools are needed.</noscript></main><footer>Keep the key private. The downloaded hash file belongs outside public_html. Existing installations keep their configuration and data.</footer><script>(()=>{let digest='';const key=document.getElementById('key'),result=document.getElementById('result'),status=document.getElementById('status');document.getElementById('generate').onclick=async()=>{try{if(!crypto.subtle)throw Error();const bytes=crypto.getRandomValues(new Uint8Array(32));key.value=btoa(String.fromCharCode(...bytes)).split('+').join('-').split('/').join('_').split('=').join('');digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key.value)))].map(n=>n.toString(16).padStart(2,'0')).join('');result.hidden=false;status.textContent='Key created locally. Save it privately, then download the hash file.'}catch{key.value='';digest='';status.textContent='Open this page on HTTPS or localhost to generate a private key.'}};document.getElementById('download').onclick=()=>{if(!digest)return;const url=URL.createObjectURL(new Blob([digest,String.fromCharCode(10)],{type:'text/plain'}));const a=document.createElement('a');a.href=url;a.download='setup-key.sha256';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);status.textContent='Hash file downloaded. Upload it outside the public document root and keep the private key.'};document.getElementById('clear').onclick=()=>{key.value='';digest='';result.hidden=true;status.textContent='Private key cleared from this page.'}})();</script></body></html>`

await mkdir(out, { recursive: true })
await mkdir(join(workspace, 'test-results'), { recursive: true })
const staging = await mkdtemp(
  join(workspace, 'test-results/deployment-packages-'),
)
const artifacts = []
async function put(target, file, files, setup) {
  const bytes = zip(files)
  await writeFile(join(out, file), bytes)
  artifacts.push({
    target,
    file,
    bytes: bytes.length,
    sha256: hash(bytes),
    setup,
  })
}
const phpBuilt = await buildPhp({
  output: join(staging, 'php'),
  buildApp: false,
})
const php = unzip(await readFile(phpBuilt.archive))
delete php['stepdoc/setup-key.sha256']
const phpManifest = JSON.parse(
  new TextDecoder().decode(php['stepdoc/manifest.json']),
)
delete phpManifest.files['setup-key.sha256']
php['stepdoc/create-setup-key.html'] = encode(
  keyPage.replace(
    '../downloads/stepdoc-php.zip',
    'https://github.com/tanzir71/stepdoc/raw/refs/heads/main/site/downloads/stepdoc-php.zip',
  ),
)
php['stepdoc/PUBLIC-DOWNLOAD.txt'] = encode(
  'This public package contains no shared installation credential. Open create-setup-key.html locally, create a private key and download setup-key.sha256. Upload the HASH file next to bootstrap.php, outside public/, before opening /setup. Keep the private key locally. No Node, Composer or build tools are needed on the host.\nRead README.md for the remaining host/passkey/backup steps.\n',
)
php['stepdoc/README.md'] = encode(
  '# Ready-built shared-hosting download\n\nNo Node, Composer or build tools are required on the host. Open create-setup-key.html locally, generate/save your private key, download setup-key.sha256 and upload that hash alongside bootstrap.php OUTSIDE public/. Then follow the host/HTTPS/passkey setup steps below. PUBLIC-DOWNLOAD.txt explains this bootstrap flow. The build commands and separately generated install-key file described below apply only to contributors building their own package.\n\n' +
    new TextDecoder().decode(php['stepdoc/README.md']),
)
phpManifest.files['README.md'] = hash(php['stepdoc/README.md'])
phpManifest.bootstrap = 'owner-generated-key-file'
for (const name of ['create-setup-key.html', 'PUBLIC-DOWNLOAD.txt'])
  phpManifest.files[name] = hash(php['stepdoc/' + name])
php['stepdoc/manifest.json'] = encode(json(phpManifest))
await put(
  'php-sqlite',
  'stepdoc-php.zip',
  php,
  'Upload the compiled package; generate the private setup key/hash locally; PHP 8.1+, PDO SQLite and HTTPS.',
)
await writeFile(join(workspace, 'site/docs/php-setup-key.html'), keyPage)

await buildWorker(join(staging, 'worker.mjs'))
const worker = await collect(app, 'app/')
worker['worker.mjs'] = await readFile(join(staging, 'worker.mjs'))
worker['wrangler.toml'] = encode(
  (await read('servers/worker/wrangler.toml'))
    .toString()
    .replace('main = "src/index.ts"', 'main = "worker.mjs"')
    .replace('directory = "../../apps/app/dist"', 'directory = "./app"'),
)
Object.assign(
  worker,
  await collect(join(workspace, 'servers/worker/migrations'), 'migrations/'),
)
const workerRequire = createRequire(
  join(workspace, 'servers/worker/package.json'),
)
await workerRequire('esbuild').build({
  entryPoints: [join(workspace, 'servers/worker/scripts/admin.ts')],
  outfile: join(staging, 'admin.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['wrangler'],
})
worker['scripts/admin.mjs'] = await readFile(join(staging, 'admin.mjs'))
worker['package.json'] = encode(
  json({
    name: 'stepdoc-cloudflare-deployment',
    private: true,
    type: 'module',
    scripts: { dev: 'wrangler dev --local', admin: 'node scripts/admin.mjs' },
    dependencies: { wrangler: '4.169.0' },
  }),
)
worker['README.md'] = encode(
  '# StepDoc Cloudflare deployment\n\nCompiled Worker, compiled SPA, D1 migrations and local admin CLI. No application compilation is needed. Install the pinned deployment tool with npm install, then run npm run admin -- key:create, npx wrangler d1 migrations apply stepdoc --local and npm run dev. Use the included LOCAL-SETUP.md for workspace/owner commands; replace its pnpm admin prefix with npm run admin --.\n\nFor your own hosted deployment, provision private D1/R2 resources, replace the placeholder database ID/bucket and localhost origin in wrangler.toml, configure the private STEPDOC_AUTH_KEY as a Worker secret, and follow Cloudflare deployment instructions. Local admin commands configure local state only; they do not provision hosted data. No resources/accounts or secrets are supplied. No GitHub Actions are required or generated.\n',
)
worker['LOCAL-SETUP.md'] = await read('servers/worker/README.md')
worker['LICENSE.txt'] = await read('LICENSE')
await put(
  'cloudflare',
  'stepdoc-cloudflare.zip',
  worker,
  'Compiled Worker + app; install Wrangler and configure/provision your own D1/R2 and private key.',
)

const node = Object.create(null)
const tracked = execFileSync(
  'git',
  [
    'ls-files',
    '-z',
    '--',
    'apps/web',
    'apps/app',
    'packages/core',
    'packages/schema',
    'packages/storage',
    'packages/ui',
    'packages/publish',
    'docs/v2',
  ],
  { cwd: workspace, windowsHide: true },
)
  .toString('utf8')
  .split('\0')
  .filter(Boolean)
for (const path of tracked) {
  if (
    /(?:^|\/)(?:e2e|tests|test-results|node_modules|\.github)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)(?:playwright|vitest)\.config|(?:^|\/)\.env(?!\.storage\.example$)/.test(
      path,
    ) ||
    /\.(?:png|zip)$/.test(path)
  )
    continue
  node[path] = await read(path)
}
for (const path of [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'LICENSE',
])
  node[path] = await read(path)
Object.assign(node, await collect(app, 'apps/app/dist/'))
const web = JSON.parse(new TextDecoder().decode(node['apps/web/package.json']))
web.scripts.build = 'node scripts/stage-client.mjs && next build'
node['apps/web/package.json'] = encode(json(web))
node['Dockerfile'] = encode(
  'FROM node:22-bookworm-slim\nWORKDIR /app\nRUN corepack enable && corepack prepare pnpm@10.33.2 --activate\nCOPY . .\nRUN pnpm install --frozen-lockfile && pnpm --filter @stepdoc/web build\nENV NODE_ENV=production STEPDOC_NODE_V2=1\nEXPOSE 3000\nCMD ["pnpm", "--filter", "@stepdoc/web", "start"]\n',
)
node['.dockerignore'] = encode(
  'node_modules\n**/node_modules\n**/.env.local\n**/.dev.vars*\n**/data\n**/.next\n.git\n',
)
node['DEPLOY.md'] = encode(
  '# StepDoc Node + Postgres deployment package\n\nThis is a source/build deployment package with the precompiled shared SPA, not an OS-specific preinstalled Node runtime. Use Node 22.12+ and pnpm 10.33.2. Run pnpm install --frozen-lockfile, then configure the private apps/web/.env.local from apps/web/.env.storage.example, follow apps/web/STORAGE_V2.md to migrate/provision your own Postgres and private Storage bucket, then pnpm --filter @stepdoc/web build and pnpm --filter @stepdoc/web storage:start. No browser/Playwright test is run by this package build. Set STEPDOC_NODE_V2=1.\n\nAlternatively build the included Dockerfile on the target platform. Supply private server configuration at runtime; never bake keys into the image. Use the storage:admin commands from STORAGE_V2.md to provision your database/workspace before starting. No database, storage account, password, auth key or deployment is supplied. For existing v1 data, use the included apps/web/MIGRATE_V1.md and storage:migrate-v1 local operator tool; it copies private drafts with client image masking and safe reruns. Keep legacy mode private until full parity.\n',
)
await put(
  'node-postgres',
  'stepdoc-node.zip',
  node,
  'Node source/build package + compiled SPA; install/build on target or use included Dockerfile; configure private Postgres/Storage.',
)

const appRequire = createRequire(join(workspace, 'apps/app/package.json'))
const vite = await import(pathToFileURL(appRequire.resolve('vite')).href)
const server = await vite.createServer({
  root: workspace,
  configFile: false,
  server: { middlewareMode: true },
  optimizeDeps: { noDiscovery: true },
  ssr: { noExternal: [/^@stepdoc\//] },
})
try {
  const { buildSite } = await server.ssrLoadModule(
    '/packages/publish/src/index.ts',
  )
  const guide = JSON.parse(await read('site/demo/guide.json'))
  const assets = Object.fromEntries(
    await Promise.all(
      guide.steps
        .filter((step) => step.screenshot)
        .map(async (step) => [
          step.id,
          {
            rendered: {
              mime: step.screenshot.rendered.endsWith('.png')
                ? 'image/png'
                : 'image/webp',
              data: new Uint8Array(
                await read('site/demo/' + step.screenshot.rendered),
              ),
            },
          },
        ]),
    ),
  )
  const icons = Object.create(null)
  for (const [name, file] of Object.entries({
    search: 'search',
    mobileSearch: 'search-mobile',
    github: 'github',
    print: 'print',
    bot: 'bot',
    file: 'file',
    copy: 'copy',
    prompt: 'prompt',
    book: 'book',
    check: 'check',
    x: 'x',
  }))
    icons[name] =
      'data:image/svg+xml;base64,' +
      (await read(`packages/publish/assets/${file}.svg`)).toString('base64')
  const site = await buildSite([{ guide, assets }], {
    title: 'StepDoc example guides',
    assets: {
      fonts: {
        sans: 'data:font/woff2;base64,' + font,
        mono:
          'data:font/woff2;base64,' +
          (await read('packages/ui/assets/fonts/GeistMono.woff2')).toString(
            'base64',
          ),
      },
      icons,
    },
  })
  await put(
    'static-site',
    'stepdoc-static-site.zip',
    site.files,
    'Ready-to-host read-only example site. Export your own guides through Documentation site ZIP in the editor.',
  )
} finally {
  await server.close()
}

for (const [target, file] of [
  ['browser-extension', 'stepdoc-offline.zip'],
  ['browser-app', 'stepdoc-browser.zip'],
]) {
  const bytes = await read('site/downloads/' + file)
  artifacts.push({
    target,
    file,
    bytes: bytes.length,
    sha256: hash(bytes),
    setup:
      target === 'browser-extension'
        ? 'Compiled Chrome/Edge/Firefox kit; no backend/build tools.'
        : 'Compiled SPA; local/static web server.',
  })
}
await writeFile(
  join(out, 'deployments.json'),
  json({ format: 'stepdoc/deployments@1', version, artifacts }),
)
await writeFile(
  join(out, 'deployments-SHA256SUMS.txt'),
  artifacts.map((value) => `${value.sha256}  ${value.file}\n`).join(''),
)
console.log(
  'Deployment downloads built: PHP, Cloudflare, Node, static site, browser app and extension kit. No deployment was performed.',
)
