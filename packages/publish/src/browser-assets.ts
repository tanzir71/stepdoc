import sans from '../../ui/assets/fonts/GeistSans.woff2?url'
import mono from '../../ui/assets/fonts/GeistMono.woff2?url'
import search from '../assets/search.svg?url'
import mobileSearch from '../assets/search-mobile.svg?url'
import github from '../assets/github.svg?url'
import print from '../assets/print.svg?url'
import bot from '../assets/bot.svg?url'
import file from '../assets/file.svg?url'
import copy from '../assets/copy.svg?url'
import prompt from '../assets/prompt.svg?url'
import book from '../assets/book.svg?url'
import check from '../assets/check.svg?url'
import x from '../assets/x.svg?url'
import type { SiteAssets } from './index'

const urls = {
  search,
  mobileSearch,
  github,
  print,
  bot,
  file,
  copy,
  prompt,
  book,
  check,
  x,
}
let pending: Promise<SiteAssets> | undefined
/** Reads only bundled assets. No provider, CDN, or backend request. */
export function loadSiteAssets(): Promise<SiteAssets> {
  return (pending ??= (async () => {
    const read = async (url: string, mime: string) => {
      const response = await fetch(url)
      if (!response.ok) throw new Error('site_assets_unavailable')
      const bytes = new Uint8Array(await response.arrayBuffer())
      let binary = ''
      for (let at = 0; at < bytes.length; at += 8192)
        binary += String.fromCharCode(...bytes.subarray(at, at + 8192))
      return `data:${mime};base64,${btoa(binary)}`
    }
    const [fonts, icons] = await Promise.all([
      Promise.all([read(sans, 'font/woff2'), read(mono, 'font/woff2')]),
      Promise.all(
        Object.entries(urls).map(
          async ([name, url]) =>
            [name, await read(url, 'image/svg+xml')] as const,
        ),
      ),
    ])
    return {
      fonts: { sans: fonts[0]!, mono: fonts[1]! },
      icons: Object.fromEntries(icons) as SiteAssets['icons'],
    }
  })().catch(() => {
    pending = undefined
    throw new Error('site_assets_unavailable')
  }))
}
