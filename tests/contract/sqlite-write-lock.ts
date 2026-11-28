import { spawn } from 'node:child_process'
import { phpRuntime } from '../../servers/php/scripts/php.mjs'

/** Hold a real private SQLite writer until the HTTP regression has completed. */
export async function holdSqliteWrite(path: string) {
  const runtime = phpRuntime()
  const child = spawn(
    runtime.binary,
    [
      ...runtime.args,
      '-r',
      `
    $db=new PDO('sqlite:'.$argv[1]);
    $db->setAttribute(PDO::ATTR_ERRMODE,PDO::ERRMODE_EXCEPTION);
    $db->exec('BEGIN IMMEDIATE');
    fwrite(STDOUT,"locked\\n");fflush(STDOUT);
    fgets(STDIN);$db->exec('ROLLBACK');
  `,
      path,
    ],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
  )
  child.stderr.resume()
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('SQLite test lock did not become ready')),
        10000,
      )
      let output = ''
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString('utf8')
        if (output.includes('locked')) {
          clearTimeout(timer)
          resolve()
        }
      })
      child.once('error', () => {
        clearTimeout(timer)
        reject(new Error('SQLite test lock could not start'))
      })
      child.once('exit', () => {
        clearTimeout(timer)
        reject(new Error('SQLite test lock exited before readiness'))
      })
    })
  } catch (error) {
    child.kill()
    throw error
  }
  return async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const ended = new Promise<void>((resolve) =>
      child.once('exit', () => resolve()),
    )
    child.stdin.end('\n')
    await ended
  }
}
