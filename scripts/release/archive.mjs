import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import {
  mkdir,
  readFile,
  readdir,
  writeFile,
  rename,
  unlink,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const workspace = fileURLToPath(new URL('../../', import.meta.url))
const require = createRequire(join(workspace, 'packages/core/package.json'))
const { zipSync, unzipSync } = require('fflate')
export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const encode = (value) => Buffer.from(value, 'utf8')
export const json = (value) => JSON.stringify(value, null, 2) + '\n'
/** Replace complete artifacts instead of truncating a watched existing file. */
export async function writeArtifact(path, bytes) {
  const target = path instanceof URL ? fileURLToPath(path) : path
  const temporary = `${target}.tmp-${process.pid}-${randomUUID()}`
  try {
    await writeFile(temporary, bytes, { flag: 'wx' })
    await rename(temporary, target)
  } finally {
    await unlink(temporary).catch(() => {})
  }
}
export function validPath(path) {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    !path.startsWith('/') &&
    !/[\\\u0000-\u001f\u007f:]/.test(path) &&
    !path
      .split('/')
      .some(
        (part) =>
          !part || part === '.' || part === '..' || part === '__proto__',
      )
  )
}
export function zip(files) {
  for (const [path, bytes] of Object.entries(files))
    if (!validPath(path) || !(bytes instanceof Uint8Array))
      throw new Error('Unsafe release entry')
  return Buffer.from(
    zipSync(files, { level: 9, mtime: new Date('2000-01-01T00:00:00Z') }),
  )
}
export function unzip(bytes) {
  if (bytes.length > 64 * 1024 * 1024)
    throw new Error('Unexpected release archive size')
  const files = unzipSync(bytes)
  if (
    Object.entries(files).some(
      ([path, value]) => !validPath(path) || value.length > 64 * 1024 * 1024,
    )
  )
    throw new Error('Unsafe release archive')
  return files
}
export async function extract(bytes, directory) {
  const files = unzip(bytes)
  for (const [path, value] of Object.entries(files)) {
    const target = join(directory, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, value)
  }
  return files
}
export async function collect(directory, prefix = '') {
  const files = Object.create(null)
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort(
    (a, b) => a.name.localeCompare(b.name, 'en'),
  )) {
    const path = prefix + entry.name
    if (!validPath(path) || entry.isSymbolicLink())
      throw new Error('Unsafe release input')
    if (entry.isDirectory())
      Object.assign(
        files,
        await collect(join(directory, entry.name), path + '/'),
      )
    else if (entry.isFile())
      files[path] = await readFile(join(directory, entry.name))
    else throw new Error('Unsupported release input')
  }
  return files
}
