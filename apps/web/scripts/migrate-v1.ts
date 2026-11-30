import { readFile, stat } from 'node:fs/promises'
import { migrateLegacy } from './migrate-v1/run'

const help =
  'Usage: storage:migrate-v1 --config <private.json> [--check]\nNo environment files are read. --check validates selected guides/images without target writes.\n'
const args = process.argv.slice(2)
if (args.length === 1 && args[0] === '--help') process.stdout.write(help)
else {
  try {
    if (
      args[0] !== '--config' ||
      !args[1] ||
      ![2, 3].includes(args.length) ||
      (args.length === 3 && args[2] !== '--check')
    )
      throw new Error()
    if ((await stat(args[1])).size > 65536) throw new Error()
    const input: unknown = JSON.parse(await readFile(args[1], 'utf8'))
    const report = await migrateLegacy(input, args[2] === '--check')
    process.stdout.write(JSON.stringify(report) + '\n')
    if (report.results.some((item) => item.status === 'failed'))
      process.exitCode = 1
  } catch {
    // Never print driver, Zod, browser or HTTP errors containing private inputs.
    process.stderr.write(
      'Migration could not start. Check private configuration, local Chromium, source read access and target health. No source data was changed.\n',
    )
    process.exitCode = 1
  }
}
