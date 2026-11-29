import { cp, mkdir, lstat, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve, dirname, join } from 'node:path'
const source = new URL('../../app/dist/', import.meta.url)
const target = new URL('../.stepdoc-client/', import.meta.url)
const web = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  destination = resolve(fileURLToPath(target))
if (
  destination !== join(web, '.stepdoc-client') ||
  (await lstat(destination).catch(() => null))?.isSymbolicLink()
)
  throw new Error('Invalid client build directory')
await rm(destination, { recursive: true, force: true })
await mkdir(target, { recursive: true })
await cp(source, target, { recursive: true, force: true })
