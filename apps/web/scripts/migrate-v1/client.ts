import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readFile } from 'node:fs/promises'
import { chromium, type Browser } from 'playwright'
import type { ImageInput, ImageOutput } from './browser'

declare global {
  interface Window {
    StepDocMigration: {
      migrationImages: {
        font: (bytes: string) => Promise<void>
        prepare: (input: ImageInput) => Promise<ImageOutput>
      }
    }
  }
}

/** A separate local browser client. Never imported by a Next route/server module. */
export async function imageClient() {
  let browser: Browser | undefined
  try {
    const appRequire = createRequire(
      new URL('../../../app/package.json', import.meta.url),
    )
    const vite = (await import(
      pathToFileURL(appRequire.resolve('vite')).href
    )) as {
      build: (
        options: unknown,
      ) => Promise<
        | { output: { type: string; code?: string }[] }
        | { output: { type: string; code?: string }[] }[]
      >
    }
    const bundled = await vite.build({
      configFile: false,
      envFile: false,
      root: fileURLToPath(new URL('.', import.meta.url)),
      logLevel: 'silent',
      build: {
        write: false,
        minify: false,
        lib: {
          entry: fileURLToPath(new URL('./browser.ts', import.meta.url)),
          name: 'StepDocMigration',
          formats: ['iife'],
        },
      },
    })
    const outputs = Array.isArray(bundled) ? bundled : [bundled]
    const code = outputs
      .flatMap((output) => output.output)
      .find((item) => item.type === 'chunk')?.code
    if (!code) throw new Error('client_unavailable')
    browser = await chromium.launch({ headless: true })
    const context = await browser.newContext({ serviceWorkers: 'block' })
    // This client receives bytes through local IPC; it cannot contact any service.
    await context.route('**/*', (route) => route.abort())
    const page = await context.newPage()
    page.setDefaultTimeout(30000)
    await page.addScriptTag({ content: code })
    const font = await readFile(
      new URL(
        '../../../../packages/ui/assets/fonts/GeistSans.woff2',
        import.meta.url,
      ),
    )
    await page.evaluate(
      (bytes) => window.StepDocMigration.migrationImages.font(bytes),
      font.toString('base64'),
    )
    return {
      prepare: (input: ImageInput) =>
        page.evaluate(
          (value) => window.StepDocMigration.migrationImages.prepare(value),
          input,
        ),
      close: () => browser!.close(),
    }
  } catch {
    await browser?.close()
    throw new Error('client_unavailable')
  }
}
