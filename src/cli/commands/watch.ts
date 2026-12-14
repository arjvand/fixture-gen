import { existsSync, realpathSync, watch } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { generate } from '../../generate'
import type { ScenarioName } from '../../scenario'
import { computeDiff, formatDiffHuman, hasDrift } from '../diff'
import { loadSchema } from '../loader'

/**
 * How long the schema file has to stay quiet before it is reloaded. One save is usually
 * several file-system events (truncate then write, or write a temporary file then rename
 * it over the original), and a reload on the first of them reads a half-written file.
 */
const DEBOUNCE_MS = 100

export interface WatchOptions {
  seed: number
  scenario?: ScenarioName | undefined
}

/** Where a watcher writes. `runWatch` connects these to the process streams. */
export interface WatchOutput {
  /** The start banner and each diff. Every call ends with a newline. */
  out: (text: string) => void
  /** Error messages. Every call ends with a newline. */
  err: (text: string) => void
  /** Called once if the watcher fails and stops by itself. Not called for `close()`. */
  onFailure?: () => void
}

export interface WatchHandle {
  /** Stop watching and release what keeps the process alive. Safe to call again. */
  close: () => void
}

const processOutput: WatchOutput = {
  out: (text) => {
    process.stdout.write(text)
  },
  err: (text) => {
    process.stderr.write(text)
  },
  onFailure: () => {
    process.exitCode = 1
    // The schema module may have left a timer or a connection open. The watcher is
    // closed and nothing more will be reported, so do not wait for those.
    setTimeout(() => process.exit(1), 50).unref()
  },
}

// The watcher can report a file name that differs from the given path in case or in
// Unicode form, so names are compared without either.
const comparable = (name: string): string => name.normalize('NFC').toLowerCase()

function errorMessage(err: unknown): string {
  const message = (err as { message?: unknown } | null | undefined)?.message
  return typeof message === 'string' ? message : String(err)
}

/**
 * Generate once, then regenerate each time `schemaFile` is saved and write what changed
 * since the last fixture that generated successfully. Rejects if the first load fails.
 */
export async function startWatch(
  schemaFile: string,
  options: WatchOptions,
  output: WatchOutput,
): Promise<WatchHandle> {
  let previous = generate(await loadSchema(schemaFile), options)

  // Watch the directory, not the file. A watcher on the file follows its inode, and an
  // editor that saves by renaming a temporary file over the original replaces the inode:
  // the first such save would be the last one reported.
  const target = realpathSync(resolve(schemaFile))
  const directory = dirname(target)
  const name = comparable(basename(target))

  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  // How many changes have been seen, so that a reload can tell when it has been overtaken.
  let changes = 0

  const close = (): void => {
    closed = true
    clearTimeout(timer)
    watcher.close()
  }

  const fail = (reason: unknown): void => {
    if (closed) return
    close()
    output.err(`Stopped watching ${schemaFile}: ${errorMessage(reason)}\n`)
    output.onFailure?.()
  }

  const reload = async (): Promise<void> => {
    const seen = changes
    // Once the file has changed again, what this reload read may be half of a save. The
    // result is dropped without a word; the newer change brings its own reload. Only the
    // reload for the latest change can report, so reports never arrive out of order.
    const superseded = (): boolean => closed || changes !== seen
    try {
      const schema = await loadSchema(schemaFile, true)
      if (superseded()) return
      const current = generate(schema, options)
      const diff = computeDiff(previous, current)
      if (hasDrift(diff)) {
        output.out(`${formatDiffHuman(diff)}\n`)
        previous = current
      }
    } catch (err) {
      if (superseded()) return
      output.err(`${errorMessage(err)}\n`)
    }
  }

  const schedule = (): void => {
    changes++
    clearTimeout(timer)
    timer = setTimeout(reload, DEBOUNCE_MS)
  }

  const watcher = watch(directory, (_event, filename) => {
    if (!existsSync(directory)) {
      // The watcher stays with the directory it was started on. Once that is gone from
      // this path, the schema file can come back without another event ever arriving.
      fail(new Error('its directory was removed or renamed'))
      return
    }
    // Not every platform reports the file name. Without one, any change in the directory
    // may be ours, and a reload that finds the fixture unchanged prints nothing.
    if (filename === null || comparable(filename) === name) schedule()
  })
  watcher.on('error', fail)

  output.out(`Watching ${schemaFile} for changes...\n`)
  return { close }
}

export async function runWatch(
  argv: string[],
  output: WatchOutput = processOutput,
): Promise<WatchHandle> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      scenario: { type: 'string' },
      seed: { type: 'string' },
    },
  })

  const schemaFile = positionals[0]
  if (!schemaFile) {
    output.err('Usage: fixture-gen watch <schema-file> [--scenario <name>] [--seed <n>]\n')
    process.exit(1)
  }

  return startWatch(
    schemaFile,
    {
      seed: values.seed !== undefined ? Number(values.seed) : 0,
      scenario: values.scenario as ScenarioName | undefined,
    },
    output,
  )
}
