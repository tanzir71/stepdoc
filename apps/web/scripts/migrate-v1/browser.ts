import { prepareCapture } from '@stepdoc/core/canvas'
import type { FlattenOptions } from '@stepdoc/core/canvas'
import type { Rect } from '@stepdoc/schema'

export interface ImageInput {
  bytes: string
  mime: string
  options: FlattenOptions
  requiredRect?: Rect
}
export interface ImageOutput {
  original: string
  rendered: string
  width: number
  height: number
}
async function encode(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const chunks: string[] = []
  for (let at = 0; at < bytes.length; at += 0x8000)
    chunks.push(String.fromCharCode(...bytes.subarray(at, at + 0x8000)))
  return btoa(chunks.join(''))
}

/** Local operator browser only. No database, Storage or API credential enters here. */
export const migrationImages = {
  async font(bytes: string) {
    const face = new FontFace('Geist', `url(data:font/woff2;base64,${bytes})`)
    document.fonts.add(await face.load())
  },
  async prepare(input: ImageInput): Promise<ImageOutput> {
    const bytes = Uint8Array.from(atob(input.bytes), (c) => c.charCodeAt(0))
    const pair = await prepareCapture(new Blob([bytes], { type: input.mime }), {
      ...input.options,
      format: 'image/png',
      redactionMode: 'solid',
      fontFamily: 'Geist',
    })
    const r = input.requiredRect
    if (
      r &&
      (r.x >= pair.original.width ||
        r.y >= pair.original.height ||
        r.x + r.width <= 0 ||
        r.y + r.height <= 0)
    )
      throw new Error('source_image_invalid')
    return {
      original: await encode(pair.original.blob),
      rendered: await encode(pair.rendered.blob),
      width: pair.rendered.width,
      height: pair.rendered.height,
    }
  },
}
