import { writeArtifact as writeFile } from './archive.mjs'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdir, readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runtimeSource } from '../../apps/extension/scripts/runtime-source.mjs'
import {
  packageExtensions,
  verifyDistribution,
} from '../../apps/extension/scripts/package.mjs'
import { collect, encode, hash, json, workspace, zip } from './archive.mjs'

const destination = join(workspace, 'site/downloads')
const notes = 'docs/v2/RELEASE.md'
const start = 'scripts/release/START_HERE.md'
export async function packagingSource() {
  const sources = await collect(join(workspace, 'scripts/release'))
  for (const path of [
    'package.json',
    notes,
    'docs/v2/OFFLINE_SITES.md',
    'docs/v2/AI.md',
    'LICENSE',
    'packages/ui/assets/fonts/OFL.txt',
    'apps/extension/scripts/package.mjs',
    'apps/extension/scripts/extension-worker.mjs',
    'apps/extension/scripts/verify-offline-exports.mjs',
  ])
    sources[path] = await readFile(join(workspace, path))
  return hash(
    Buffer.concat(
      Object.entries(sources)
        .sort(([a], [b]) => a.localeCompare(b, 'en'))
        .map(([path, bytes]) => {
          const normalized = encode(
            bytes.toString('utf8').replaceAll('\r\n', '\n'),
          )
          return Buffer.concat([
            encode(path + '\0' + normalized.length + '\0'),
            normalized,
          ])
        }),
    ),
  )
}
async function currentInputs() {
  return {
    runtimeSourceSha256: await runtimeSource(),
    packagingSourceSha256: await packagingSource(),
  }
}
async function compose() {
  const inputs = await currentInputs()
  const extensions = await verifyDistribution()
  const app = await collect(join(workspace, 'apps/app/dist'))
  if (
    !app['index.html'] ||
    !app['theme-init.js'] ||
    !Object.keys(app).some((path) => /assets\/fonts\/.*\.woff2$/.test(path))
  )
    throw new Error('Compiled browser app is incomplete')
  for (const path of Object.keys(app))
    if (
      !/\.(?:html|js|css|svg|png|webp|woff2|json|txt)$/.test(path) ||
      /(?:^|\/)(?:\.env[^/]*|node_modules|fixtures|e2e|data)(?:\/|$)|\.(?:map|tsx?)$/.test(
        path,
      )
    )
      throw new Error('Private or uncompiled browser input')
  if (app['index.html'].toString('utf8').includes('name="stepdoc-api"'))
    throw new Error('Expected browser-only client')
  const license = await readFile(join(workspace, 'LICENSE'))
  const fontLicense = await readFile(
    join(workspace, 'packages/ui/assets/fonts/OFL.txt'),
  )
  app['serve.mjs'] = await readFile(
    join(workspace, 'scripts/release/serve.mjs'),
  )
  for (const launcher of ['start-stepdoc.cmd', 'start-stepdoc.sh'])
    app[launcher] = await readFile(join(workspace, 'scripts/release', launcher))
  app['START_HERE.md'] = await readFile(join(workspace, start))
  app['LICENSE.txt'] = license
  app['OFL.txt'] = fontLicense
  app['docs/RELEASE.md'] = await readFile(join(workspace, notes))
  app['docs/OFFLINE_SITES.md'] = await readFile(
    join(workspace, 'docs/v2/OFFLINE_SITES.md'),
  )
  app['docs/AI.md'] = await readFile(join(workspace, 'docs/v2/AI.md'))
  const browser = zip(app)
  const payload = Object.create(null)
  const artifacts = []
  for (const name of ['chrome', 'edge', 'firefox']) {
    const info = extensions.browsers[name]
    const path = `extensions/${info.file}`
    const bytes = await readFile(join(destination, info.file))
    payload[path] = bytes
    artifacts.push({
      path,
      target: name,
      bytes: bytes.length,
      sha256: hash(bytes),
      signed: false,
    })
  }
  payload['browser/stepdoc-browser.zip'] = browser
  artifacts.push({
    path: 'browser/stepdoc-browser.zip',
    target: 'browser',
    bytes: browser.length,
    sha256: hash(browser),
  })
  payload['START_HERE.md'] = await readFile(join(workspace, start))
  payload['docs/RELEASE.md'] = await readFile(join(workspace, notes))
  payload['docs/OFFLINE_SITES.md'] = await readFile(
    join(workspace, 'docs/v2/OFFLINE_SITES.md'),
  )
  payload['docs/AI.md'] = await readFile(join(workspace, 'docs/v2/AI.md'))
  payload['LICENSE.txt'] = license
  payload['OFL.txt'] = fontLicense
  const files = Object.fromEntries(
    Object.entries(payload)
      .sort(([a], [b]) => a.localeCompare(b, 'en'))
      .map(([path, bytes]) => [
        path,
        { sha256: hash(bytes), bytes: bytes.length },
      ]),
  )
  const manifest = {
    format: 'stepdoc/offline-release@1',
    version: extensions.version,
    qualification: 'local-smoke-only',
    scope: 'offline-extension-and-browser-client',
    ...inputs,
    artifacts,
    files,
  }
  payload['release-manifest.json'] = encode(json(manifest))
  payload['SHA256SUMS.txt'] = encode(
    Object.entries(payload)
      .sort(([a], [b]) => a.localeCompare(b, 'en'))
      .map(([path, bytes]) => `${hash(bytes)}  ${path}\n`)
      .join(''),
  )
  const kit = zip(payload)
  const downloads = {
    ...manifest,
    bundle: {
      file: 'stepdoc-offline.zip',
      bytes: kit.length,
      sha256: hash(kit),
    },
    browser: {
      file: 'stepdoc-browser.zip',
      bytes: browser.length,
      sha256: hash(browser),
    },
  }
  const checksums = [
    downloads.bundle,
    downloads.browser,
    ...Object.values(extensions.browsers),
  ]
    .map((file) => `${file.sha256}  ${file.file}\n`)
    .join('')
  if (json(inputs) !== json(await currentInputs()))
    throw new Error('Release source changed while packaging')
  return {
    'stepdoc-browser.zip': browser,
    'stepdoc-offline.zip': kit,
    'release.json': encode(json(downloads)),
    'SHA256SUMS.txt': encode(checksums),
  }
}
export async function checkRelease() {
  const expected = await compose()
  for (const [name, bytes] of Object.entries(expected))
    if (!bytes.equals(await readFile(join(destination, name))))
      throw new Error(`Stale or corrupt release file: ${name}`)
  return JSON.parse(expected['release.json'].toString('utf8'))
}
function run(args, cwd = workspace) {
  return new Promise((accept, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      windowsHide: true,
      stdio: 'inherit',
    })
    const handlers = ['SIGINT', 'SIGTERM'].map((signal) => {
      const stop = () => child.kill(signal)
      process.once(signal, stop)
      return [signal, stop]
    })
    const clear = () =>
      handlers.forEach(([signal, handler]) =>
        process.removeListener(signal, handler),
      )
    child.once('error', () => {
      clear()
      reject(new Error('Release build could not start'))
    })
    child.once('exit', (code) => {
      clear()
      code === 0 ? accept() : reject(new Error('Release build failed'))
    })
  })
}
export async function buildRelease() {
  const before = await currentInputs()
  const pnpm = process.env.npm_execpath
  if (!pnpm || !/pnpm/i.test(pnpm)) throw new Error('Run pnpm release:build')
  console.log(
    'Building the standalone browser app and three compiled extensions…',
  )
  await run([pnpm, '--filter', '@stepdoc/app', 'exec', 'vite', 'build'])
  await run([pnpm, '--filter', '@stepdoc/extension', 'build:all'])
  await packageExtensions()
  if (json(before) !== json(await currentInputs()))
    throw new Error('Release source changed during build')
  const files = await compose()
  await mkdir(destination, { recursive: true })
  await mkdir(join(workspace, 'dist'), { recursive: true })
  for (const [name, bytes] of Object.entries(files)) {
    await writeFile(join(destination, name), bytes)
    await writeFile(join(workspace, 'dist', name), bytes)
  }
  const result = await checkRelease()
  const pending = encode(
    json({
      format: 'stepdoc/release-smoke@1',
      version: result.version,
      bundleSha256: result.bundle.sha256,
      runtimeSourceSha256: result.runtimeSourceSha256,
      packagingSourceSha256: result.packagingSourceSha256,
      level: 'smoke-only',
      status: 'pending',
      steps: [],
    }),
  )
  await writeFile(join(destination, 'smoke-results.json'), pending)
  await writeFile(join(workspace, 'dist/smoke-results.json'), pending)
  return result
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const result = process.argv.includes('--check')
    ? await checkRelease()
    : await buildRelease()
  console.log(
    `Offline release ${result.version} ${process.argv.includes('--check') ? 'verified' : 'packaged'}; ${result.artifacts.length} compiled artifacts; smoke qualification only.`,
  )
}
