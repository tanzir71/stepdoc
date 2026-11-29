import { loadEnvFile } from 'node:process'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { admin } from '../src/storage-v2/admin'
import { ApiError, config } from '../src/storage-v2/config'
import { Objects } from '../src/storage-v2/objects'

try {
  const [command, option, file, ...extra] = process.argv.slice(2)
  if (
    !command ||
    extra.length ||
    (option !== undefined && (option !== '--env-file' || !file))
  )
    throw new ApiError('invalid_options')
  try {
    loadEnvFile(
      file
        ? resolve(file)
        : fileURLToPath(new URL('../.env.local', import.meta.url)),
    )
  } catch (error) {
    if (
      file ||
      !error ||
      typeof error !== 'object' ||
      !('code' in error) ||
      error.code !== 'ENOENT'
    )
      throw error
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of process.stdin) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += bytes.length
    if (size > 8192) throw new ApiError('invalid_options')
    chunks.push(bytes)
  }
  let input: unknown
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(
      Buffer.concat(chunks),
    )
    input = text.trim() ? (JSON.parse(text) as unknown) : {}
  } catch {
    throw new ApiError('invalid_options')
  }
  let result: unknown
  if (command === 'bucket:create') {
    if (
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      Object.keys(input).length
    )
      throw new ApiError('invalid_options')
    await new Objects(config()).create()
    result = { privateBucket: true }
  } else
    result = await admin(
      process.env.STEPDOC_DATABASE_ADMIN_URL ?? '',
      command,
      input,
    )
  process.stdout.write(JSON.stringify(result) + '\n')
} catch (error) {
  const code = error instanceof ApiError ? error.code : 'storage_unavailable'
  process.stderr.write(
    JSON.stringify({
      error: { code, message: 'Local administration failed.' },
    }) + '\n',
  )
  process.exitCode = 1
}
