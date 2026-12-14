import { type ChildProcess, spawn } from 'node:child_process'
import {
  type FSWatcher,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  watch,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  type WatchHandle,
  type WatchOptions,
  type WatchOutput,
  runWatch,
  startWatch,
} from '../../src/cli/commands/watch'
import { loadSchema } from '../../src/cli/loader'
import { generate } from '../../src/generate'

// `fs.watch` stays the real one. The watchers it returns are recorded so that a test can
// make one fail, which no file operation does on Linux.
const watchers = vi.hoisted(() => [] as FSWatcher[])
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const realWatch = actual.watch as (...args: unknown[]) => FSWatcher
  const watch = (...args: unknown[]): FSWatcher => {
    const watcher = realWatch(...args)
    watchers.push(watcher)
    return watcher
  }
  return { ...actual, watch }
})

// The real loader, wrapped in a spy: its calls are how a test knows that the watcher has
// reloaded the file, including the reloads that print nothing.
vi.mock('../../src/cli/loader', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/cli/loader')>()
  return { ...actual, loadSchema: vi.fn(actual.loadSchema) }
})

const WAIT = { timeout: 10_000, interval: 10 }
// A temporary directory has no node_modules, so the schema modules import zod by URL.
const ZOD_URL = pathToFileURL(resolve('node_modules/zod/index.js')).href

const DRAFT = 'status: z.literal("draft")'
const PUBLISHED = 'status: z.literal("published")'
const ARCHIVED = 'status: z.literal("archived")'

/** A schema module as a user writes it: a zod object as the default export. */
const schemaSource = (fields: string): string =>
  `import { z } from ${JSON.stringify(ZOD_URL)}\nexport default z.object({ ${fields} })\n`

const banner = (path: string): string => `Watching ${path} for changes...\n`

const watcherCount = (): number =>
  process.getActiveResourcesInfo().filter((resource) => resource === 'FSEventWrap').length

// Taken before any test fakes the timers, so that waiting always happens in real time.
const realSetTimeout = setTimeout
const pause = (ms: number): Promise<void> => new Promise((done) => realSetTimeout(done, ms))

/** Polls until `condition` holds. Unlike `vi.waitFor`, it never advances faked timers. */
async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = performance.now() + WAIT.timeout
  while (!condition()) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await pause(5)
  }
}

/**
 * The built CLI, or `undefined` when there is none or it is older than the sources. A
 * stale build is not the code under test, so the end-to-end tests skip it as well.
 */
function builtCli(): string | undefined {
  const cli = resolve('dist/cli.js')
  if (!existsSync(cli)) return undefined
  const newestIn = (directory: string): number =>
    Math.max(
      ...readdirSync(directory, { withFileTypes: true }).map((entry) => {
        const path = join(directory, entry.name)
        return entry.isDirectory() ? newestIn(path) : statSync(path).mtimeMs
      }),
    )
  return statSync(cli).mtimeMs >= newestIn(resolve('src')) ? cli : undefined
}

function createSink() {
  const stdout: string[] = []
  const stderr: string[] = []
  const onFailure = vi.fn()
  const output: WatchOutput = {
    out: (text) => {
      stdout.push(text)
    },
    err: (text) => {
      stderr.push(text)
    },
    onFailure,
  }
  return { stdout, stderr, onFailure, output }
}

describe('watch', { timeout: 30_000 }, () => {
  let dir: string
  let file: string
  const handles: WatchHandle[] = []
  const children: ChildProcess[] = []
  const releases: Array<() => void> = []

  const save = (fields: string): void => writeFileSync(file, schemaSource(fields))

  /** Save the way many editors do: write a temporary file, then rename it over the original. */
  const replace = (text: string): void => {
    const temporary = join(dir, '.schema.mjs.tmp')
    writeFileSync(temporary, text)
    renameSync(temporary, file)
  }

  /** Save the way vim does by default: move the original aside, then write a new file. */
  const moveAsideAndWrite = (text: string): void => {
    const backup = `${file}~`
    renameSync(file, backup)
    writeFileSync(file, text)
    unlinkSync(backup)
  }

  /** Start a watcher on `target` and count reloads from here on. */
  async function start(options: Partial<WatchOptions> = {}, target = file) {
    const sink = createSink()
    const handle = await startWatch(target, { seed: 0, ...options }, sink.output)
    handles.push(handle)
    vi.mocked(loadSchema).mockClear()
    return { handle, ...sink }
  }

  /** Resolves when the watcher has finished its `count`th reload and reported the outcome. */
  async function reloaded(count: number): Promise<void> {
    const load = vi.mocked(loadSchema)
    await until(() => load.mock.results.length >= count, `reload ${count} to start`)
    await Promise.allSettled(load.mock.results.map((result) => result.value))
    // The watcher reports in the continuation of the load; let that run first.
    await new Promise((done) => setImmediate(done))
  }

  /**
   * Keeps the watcher's next reload from finishing until `release()` is called, as a slow
   * import would. `loaded` resolves once that reload has read the file.
   */
  function holdNextReload() {
    let release = (): void => {}
    let markLoaded = (): void => {}
    const held = new Promise<void>((done) => {
      release = done
    })
    const loaded = new Promise<void>((done) => {
      markLoaded = done
    })
    releases.push(() => release())
    const load = vi.mocked(loadSchema)
    const realLoad = load.getMockImplementation() as typeof loadSchema
    load.mockImplementationOnce(async (...args) => {
      try {
        return await realLoad(...args)
      } finally {
        markLoaded()
        await held
      }
    })
    return { loaded, release: () => release() }
  }

  /**
   * Resolves when the watcher has seen a change and is holding a reload back for the file
   * to settle. Only for tests that fake `setTimeout`, where that reload then waits for the
   * test to advance the clock.
   */
  const reloadPending = (): Promise<void> =>
    until(() => vi.getTimerCount() > 0, 'the watcher to see the change')

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fg-watch-'))
    file = join(dir, 'schema.mjs')
    watchers.length = 0
  })

  afterEach(async () => {
    vi.useRealTimers()
    // A reload that a failed test left held must not hold up the tests after it.
    for (const release of releases.splice(0)) release()
    for (const handle of handles.splice(0)) handle.close()
    for (const child of children.splice(0)) child.kill('SIGKILL')
    rmSync(dir, { recursive: true, force: true })
    // No test may leave a watcher behind, whether it passed or not.
    await until(() => watcherCount() === 0, 'every watcher to close')
  })

  describe('startWatch', () => {
    it('prints the start banner once the first fixture is generated', async () => {
      save(DRAFT)
      const { stdout, stderr } = await start()

      expect(stdout).toEqual([`Watching ${file} for changes...\n`])
      expect(stderr).toEqual([])
      expect(watcherCount()).toBe(1)
    })

    it('prints changed, added and removed fields when a save changes the fixture', async () => {
      save(`${DRAFT}, legacy: z.literal(true)`)
      const { stdout, stderr } = await start()

      save(`${PUBLISHED}, priority: z.literal(3)`)
      await reloaded(1)

      expect(stdout).toEqual([
        banner(file),
        '~ status: "draft" → "published"\n+ priority: 3\n- legacy: true\n',
      ])
      expect(stderr).toEqual([])
    })

    it('compares each save with the one before it', async () => {
      save(DRAFT)
      const { stdout } = await start()

      save(PUBLISHED)
      await reloaded(1)
      save(ARCHIVED)
      await reloaded(2)

      expect(stdout).toEqual([
        banner(file),
        '~ status: "draft" → "published"\n',
        '~ status: "published" → "archived"\n',
      ])
    })

    it('prints nothing for a save that leaves the fixture unchanged', async () => {
      const fields = `${DRAFT}, tags: z.array(z.string()).min(2).max(2)`
      save(fields)
      const { stdout, stderr } = await start()

      save(fields)
      await reloaded(1)
      writeFileSync(file, `${schemaSource(fields)}// reformatted, same schema\n`)
      await reloaded(2)

      expect(stdout).toEqual([banner(file)])
      expect(stderr).toEqual([])
    })

    it('reports a change inside an array at the index of the element', async () => {
      save(`${DRAFT}, tags: z.array(z.string()).min(2).max(2)`)
      const { stdout } = await start()

      save(`${DRAFT}, tags: z.array(z.string()).min(3).max(3)`)
      await reloaded(1)

      const longer = generate(z.object({ tags: z.array(z.string()).min(3).max(3) }), { seed: 0 })
      expect(stdout).toEqual([banner(file), `+ tags.2: ${JSON.stringify(longer.tags[2])}\n`])
    })

    it('reloads once for a burst of saves and reports where they ended up', async () => {
      save(DRAFT)
      const { stdout } = await start()

      // Three saves before the watcher gets a turn. Identical events in a row are merged
      // by the kernel, so the styles are mixed to keep them apart.
      save(PUBLISHED)
      replace(schemaSource(`${PUBLISHED}, priority: z.literal(3)`))
      moveAsideAndWrite(schemaSource(ARCHIVED))
      await reloaded(1)

      expect(stdout).toEqual([banner(file), '~ status: "draft" → "archived"\n'])
      expect(loadSchema).toHaveBeenCalledTimes(1)
    })

    it('waits for a save that truncates the file before it writes it', async () => {
      save(DRAFT)
      const { stdout, stderr } = await start()

      closeSync(openSync(file, 'w'))
      await pause(30)
      save(PUBLISHED)

      await vi.waitFor(
        () => expect(stdout).toEqual([banner(file), '~ status: "draft" → "published"\n']),
        WAIT,
      )
      expect(stderr).toEqual([])
    })

    it.each<[string, (text: string) => void]>([
      ['overwrites the file in place', (text) => writeFileSync(file, text)],
      ['writes a temporary file and renames it over the original', (text) => replace(text)],
      ['moves the original aside and writes a new file', (text) => moveAsideAndWrite(text)],
    ])('keeps reporting when the editor %s', async (_style, write) => {
      save(DRAFT)
      const { stdout, stderr } = await start()

      write(schemaSource(PUBLISHED))
      await reloaded(1)
      write(schemaSource(ARCHIVED))
      await reloaded(2)
      write(schemaSource(DRAFT))
      await reloaded(3)

      expect(stdout).toEqual([
        banner(file),
        '~ status: "draft" → "published"\n',
        '~ status: "published" → "archived"\n',
        '~ status: "archived" → "draft"\n',
      ])
      expect(stderr).toEqual([])
      expect(loadSchema).toHaveBeenCalledTimes(3)
    })

    it('reports an invalid save, keeps watching and compares with the last good fixture', async () => {
      save(DRAFT)
      const { stdout, stderr } = await start()

      writeFileSync(file, 'export const notASchema = 1\n')
      await reloaded(1)
      expect(stderr).toEqual([`No default or named 'schema' export found in ${file}\n`])

      writeFileSync(file, 'throw new Error("boom")\n')
      await reloaded(2)
      expect(stderr.slice(1)).toEqual(['boom\n'])

      // The wording of a syntax error belongs to whatever loads the module.
      writeFileSync(file, 'export default {{{\n')
      await reloaded(3)
      expect(stderr).toHaveLength(3)
      expect(stderr[2]).toMatch(/syntax|unexpected token/i)
      expect(stdout).toEqual([banner(file)])

      save(PUBLISHED)
      await reloaded(4)
      expect(stdout).toEqual([banner(file), '~ status: "draft" → "published"\n'])
      expect(stderr).toHaveLength(3)
    })

    it('prints nothing when an invalid file is put back as it was', async () => {
      save(DRAFT)
      const { stdout, stderr } = await start()

      writeFileSync(file, 'export const notASchema = 1\n')
      await reloaded(1)
      save(DRAFT)
      await reloaded(2)

      expect(stdout).toEqual([banner(file)])
      expect(stderr).toHaveLength(1)
    })

    it('drops a reload that a newer save has overtaken', async () => {
      save(DRAFT)
      const { stdout, stderr } = await start()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

      const first = holdNextReload()

      // The first reload reads a file that is only half there ...
      writeFileSync(file, 'export const halfWritten = 1\n')
      await reloadPending()
      await vi.advanceTimersByTimeAsync(100)
      await first.loaded

      // ... and the rest of the save lands before that reload has finished.
      save(PUBLISHED)
      await reloadPending()
      first.release()
      await reloaded(1)
      expect(stdout).toEqual([banner(file)])
      expect(stderr).toEqual([])

      await vi.advanceTimersByTimeAsync(100)
      await reloaded(2)
      expect(stdout).toEqual([banner(file), '~ status: "draft" → "published"\n'])
      expect(stderr).toEqual([])
    })

    it('lets a newer save report while an older reload is still running', async () => {
      save(DRAFT)
      const { stdout, stderr } = await start()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const first = holdNextReload()

      // The reload for the first save reads "published" and is then held.
      save(PUBLISHED)
      await reloadPending()
      await vi.advanceTimersByTimeAsync(100)
      await first.loaded

      // The second save is reloaded and reported without waiting for the first.
      save(ARCHIVED)
      await reloadPending()
      await vi.advanceTimersByTimeAsync(100)
      await until(() => stdout.length === 2, 'the newer reload to report')
      expect(stdout).toEqual([banner(file), '~ status: "draft" → "archived"\n'])

      // When the first reload finishes at last, what it read is out of date and is dropped.
      first.release()
      await reloaded(2)
      expect(stdout).toEqual([banner(file), '~ status: "draft" → "archived"\n'])
      expect(stderr).toEqual([])
    })

    it('ignores the other files in the directory', async () => {
      save(DRAFT)
      const { stdout } = await start()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

      // A second watcher on the directory tells the test that the event has been delivered.
      const delivered = new Promise<void>((done) => {
        const probe = watch(dir, (_event, filename) => {
          if (filename !== 'notes.txt') return
          probe.close()
          done()
        })
      })
      writeFileSync(join(dir, 'notes.txt'), 'not a schema')
      await delivered
      await new Promise((done) => setImmediate(done))

      expect(vi.getTimerCount()).toBe(0)
      expect(loadSchema).not.toHaveBeenCalled()
      expect(stdout).toEqual([banner(file)])
    })

    it('reloads for a file name that differs from the schema file only in case', async () => {
      save(DRAFT)
      const { stdout } = await start()

      // On a case-insensitive file system this is the schema file itself, under the name
      // the watcher may report for it. Elsewhere it is a neighbour, and the reload it
      // causes finds nothing new.
      writeFileSync(join(dir, 'SCHEMA.mjs'), schemaSource(DRAFT))
      await reloaded(1)

      expect(stdout).toEqual([banner(file)])
      expect(loadSchema).toHaveBeenCalledTimes(1)
    })

    it('reports a deleted file once and picks it up again when it comes back', async () => {
      save(DRAFT)
      const { stdout, stderr } = await start()

      unlinkSync(file)
      await reloaded(1)
      expect(stderr).toHaveLength(1)
      expect(stderr[0]).toContain(file)
      expect(stdout).toEqual([banner(file)])

      save(PUBLISHED)
      await reloaded(2)
      expect(stdout).toEqual([banner(file), '~ status: "draft" → "published"\n'])
      expect(stderr).toHaveLength(1)
    })

    it('stops with one message when its directory is removed', async () => {
      save(DRAFT)
      const { stdout, stderr, onFailure } = await start()

      rmSync(dir, { recursive: true, force: true })
      await until(() => onFailure.mock.calls.length > 0, 'the watcher to give up')
      expect(onFailure).toHaveBeenCalledTimes(1)

      expect(stderr).toEqual([`Stopped watching ${file}: its directory was removed or renamed\n`])
      expect(stdout).toEqual([banner(file)])
      expect(loadSchema).not.toHaveBeenCalled()
      await until(() => watcherCount() === 0, 'the watcher to close')
    })

    it('reports an error from the watcher itself instead of throwing, and stops', async () => {
      save(DRAFT)
      const { stderr, onFailure } = await start()
      const watcher = watchers[0]

      const failure = new Error('EPERM: operation not permitted, watch')
      expect(() => watcher?.emit('error', failure)).not.toThrow()
      expect(() => watcher?.emit('error', failure)).not.toThrow()

      expect(stderr).toEqual([`Stopped watching ${file}: EPERM: operation not permitted, watch\n`])
      expect(onFailure).toHaveBeenCalledTimes(1)
      await until(() => watcherCount() === 0, 'the watcher to close')
    })

    it('prints nothing after close()', async () => {
      save(DRAFT)
      const closed = await start()
      closed.handle.close()
      // A second watcher on the same file shows that the save below can be seen.
      const open = await start()

      save(PUBLISHED)
      await reloaded(1)

      expect(open.stdout).toEqual([banner(file), '~ status: "draft" → "published"\n'])
      expect(closed.stdout).toEqual([banner(file)])
      expect(closed.stderr).toEqual([])
      expect(loadSchema).toHaveBeenCalledTimes(1)
    })

    it('prints nothing for a reload that finishes after close()', async () => {
      save(DRAFT)
      const { handle, stdout, stderr } = await start()
      const reload = holdNextReload()

      save(PUBLISHED)
      await reload.loaded
      handle.close()
      reload.release()
      await reloaded(1)

      expect(stdout).toEqual([banner(file)])
      expect(stderr).toEqual([])
    })

    it('close() leaves neither a watcher nor a waiting reload behind', async () => {
      save(DRAFT)
      const { handle, stdout, onFailure } = await start()
      expect(watcherCount()).toBe(1)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

      save(PUBLISHED)
      await reloadPending()
      handle.close()

      expect(vi.getTimerCount()).toBe(0)
      await until(() => watcherCount() === 0, 'the watcher to close')
      expect(loadSchema).not.toHaveBeenCalled()
      expect(stdout).toEqual([banner(file)])
      expect(() => handle.close()).not.toThrow()
      expect(onFailure).not.toHaveBeenCalled()
    })

    it.skipIf(process.platform === 'win32')(
      'follows a symlinked schema file to the file it points at',
      async () => {
        const realDir = join(dir, 'real')
        mkdirSync(realDir)
        const target = join(realDir, 'schema.mjs')
        writeFileSync(target, schemaSource(DRAFT))
        const link = join(dir, 'link.mjs')
        symlinkSync(target, link)
        const { stdout } = await start({}, link)

        writeFileSync(target, schemaSource(PUBLISHED))
        await reloaded(1)
        const temporary = join(realDir, '.schema.mjs.tmp')
        writeFileSync(temporary, schemaSource(ARCHIVED))
        renameSync(temporary, target)
        await reloaded(2)

        expect(stdout).toEqual([
          banner(link),
          '~ status: "draft" → "published"\n',
          '~ status: "published" → "archived"\n',
        ])
      },
    )

    it('does not see a change to a module that the schema file imports', async () => {
      const shared = join(dir, 'shared.mjs')
      const source = (extra = ''): string =>
        `import { z } from ${JSON.stringify(ZOD_URL)}\nimport { status } from './shared.mjs'\nexport default z.object({ status: z.literal(status)${extra} })\n`
      writeFileSync(shared, 'export const status = "draft"\n')
      writeFileSync(file, source())
      const { stdout } = await start()

      // Not the watched file: no reload. And when the schema file is saved afterwards,
      // the import still resolves to the module that is already loaded.
      writeFileSync(shared, 'export const status = "published"\n')
      writeFileSync(file, source(', priority: z.literal(3)'))
      await reloaded(1)

      expect(stdout).toEqual([banner(file), '+ priority: 3\n'])
      expect(loadSchema).toHaveBeenCalledTimes(1)
    })

    it('rejects, and watches nothing, when the schema file cannot be loaded at the start', async () => {
      const { stdout, output } = createSink()

      await expect(startWatch(join(dir, 'missing.mjs'), { seed: 0 }, output)).rejects.toThrow()
      writeFileSync(file, 'export const notASchema = 1\n')
      await expect(startWatch(file, { seed: 0 }, output)).rejects.toThrow(
        `No default or named 'schema' export found in ${file}`,
      )

      expect(stdout).toEqual([])
      expect(watcherCount()).toBe(0)
    })
  })

  describe('runWatch', () => {
    const CODE = 'code: z.number().int().min(0).max(1000000)'
    const codeFor = (seed: number): number =>
      generate(z.object({ code: z.number().int().min(0).max(1000000) }), { seed }).code

    /** Run the command with `flags` and count reloads from here on. */
    async function run(flags: string[]) {
      const sink = createSink()
      handles.push(await runWatch([file, ...flags], sink.output))
      vi.mocked(loadSchema).mockClear()
      return sink
    }

    it('generates with seed 0 when --seed is not given', async () => {
      save(DRAFT)
      const { stdout } = await run([])

      save(`${DRAFT}, ${CODE}`)
      await reloaded(1)

      expect(stdout).toEqual([banner(file), `+ code: ${codeFor(0)}\n`])
    })

    it('honours --seed', async () => {
      expect(codeFor(7)).not.toBe(codeFor(0))
      save(DRAFT)
      const { stdout } = await run(['--seed', '7'])

      save(`${DRAFT}, ${CODE}`)
      await reloaded(1)

      expect(stdout).toEqual([banner(file), `+ code: ${codeFor(7)}\n`])
    })

    it('honours --scenario', async () => {
      save('age: z.number().int().min(0).max(120)')
      const { stdout } = await run(['--scenario', 'boundary-max'])

      save('age: z.number().int().min(0).max(99)')
      await reloaded(1)

      expect(stdout).toEqual([banner(file), '~ age: 120 → 99\n'])
    })

    it('rejects when the first fixture cannot be generated', async () => {
      save(DRAFT)
      const { stdout, output } = createSink()

      await expect(runWatch([file, '--scenario', 'no-such-scenario'], output)).rejects.toThrow(
        'unknown scenario "no-such-scenario"',
      )

      expect(stdout).toEqual([])
      expect(watcherCount()).toBe(0)
    })

    it('prints the usage message and exits with code 1 without a schema file', async () => {
      const { stdout, stderr, output } = createSink()
      const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
        throw new Error('process.exit')
      })

      try {
        await expect(runWatch([], output)).rejects.toThrow('process.exit')
        expect(exit).toHaveBeenCalledWith(1)
      } finally {
        exit.mockRestore()
      }

      expect(stderr).toEqual([
        'Usage: fixture-gen watch <schema-file> [--scenario <name>] [--seed <n>]\n',
      ])
      expect(stdout).toEqual([])
    })
  })

  const cli = builtCli()
  describe.skipIf(cli === undefined)('built CLI', () => {
    /** Run `fixture-gen watch` on `target` as a user does and collect what it prints. */
    function spawnWatch(target: string) {
      const child = spawn(process.execPath, [cli as string, 'watch', target], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      children.push(child)
      const printed = { stdout: '', stderr: '' }
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        printed.stdout += chunk
      })
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        printed.stderr += chunk
      })
      // 'close', not 'exit': by then everything the process printed has been read.
      const exited = new Promise<NodeJS.Signals | number | null>((done, fail) => {
        child.once('error', fail)
        child.once('close', (code, signal) => done(signal ?? code))
      })
      return { child, printed, exited }
    }

    it('prints a diff or an error for each save until it is interrupted', async () => {
      save(DRAFT)
      const { child, printed, exited } = spawnWatch(file)
      const diffs = [
        '~ status: "draft" → "published"\n',
        '~ status: "published" → "archived"\n',
        '~ status: "archived" → "draft"\n',
        '~ status: "draft" → "published"\n',
      ]
      const stdout = async (count: number): Promise<void> => {
        const expected = banner(file) + diffs.slice(0, count).join('')
        await vi.waitFor(() => expect(printed.stdout).toBe(expected), WAIT)
      }

      await stdout(0)
      save(PUBLISHED)
      await stdout(1)
      replace(schemaSource(ARCHIVED))
      await stdout(2)
      save(DRAFT)
      await stdout(3)
      expect(printed.stderr).toBe('')

      const invalid = `No default or named 'schema' export found in ${file}\n`
      writeFileSync(file, 'export const notASchema = 1\n')
      await vi.waitFor(() => expect(printed.stderr).toBe(invalid), WAIT)
      save(PUBLISHED)
      await stdout(4)
      expect(printed.stderr).toBe(invalid)

      child.kill('SIGINT')
      expect(await exited).toBe('SIGINT')
    })

    it('reloads a CommonJS schema file', async () => {
      // Node caches a CommonJS module by file name, so the query on the reload URL alone
      // does not bring a new copy. Only a real Node process shows this.
      const zod = JSON.stringify(resolve('node_modules/zod'))
      const source = (fields: string): string =>
        `const { z } = require(${zod})\nmodule.exports = z.object({ ${fields} })\n`
      for (const name of ['schema.cjs', 'schema.js']) {
        // The temporary directory has no package.json, so a `.js` file is CommonJS too.
        const target = join(dir, name)
        writeFileSync(target, source(DRAFT))
        const { child, printed, exited } = spawnWatch(target)
        await vi.waitFor(() => expect(printed.stdout).toBe(banner(target)), WAIT)

        writeFileSync(target, source(PUBLISHED))
        const first = `${banner(target)}~ status: "draft" → "published"\n`
        await vi.waitFor(() => expect(printed.stdout).toBe(first), WAIT)
        writeFileSync(target, source(ARCHIVED))
        const second = `${first}~ status: "published" → "archived"\n`
        await vi.waitFor(() => expect(printed.stdout).toBe(second), WAIT)
        expect(printed.stderr).toBe('')

        child.kill('SIGINT')
        expect(await exited).toBe('SIGINT')
      }
    })

    it('exits with code 1 by itself when the directory of the schema file is removed', async () => {
      const schemas = join(dir, 'schemas')
      mkdirSync(schemas)
      const target = join(schemas, 'schema.mjs')
      writeFileSync(target, schemaSource(DRAFT))
      const { printed, exited } = spawnWatch(target)
      await vi.waitFor(() => expect(printed.stdout).toBe(banner(target)), WAIT)

      rmSync(schemas, { recursive: true, force: true })

      expect(await exited).toBe(1)
      expect(printed.stderr).toBe(
        `Stopped watching ${target}: its directory was removed or renamed\n`,
      )
      expect(printed.stdout).toBe(banner(target))
    })

    it('exits after a failure even when the schema module keeps the process busy', async () => {
      const schemas = join(dir, 'schemas')
      mkdirSync(schemas)
      const target = join(schemas, 'schema.mjs')
      // As a schema file that imports application code with a timer or an open connection.
      writeFileSync(target, `${schemaSource(DRAFT)}setInterval(() => {}, 1000)\n`)
      const { printed, exited } = spawnWatch(target)
      await vi.waitFor(() => expect(printed.stdout).toBe(banner(target)), WAIT)

      rmSync(schemas, { recursive: true, force: true })

      expect(await exited).toBe(1)
      expect(printed.stderr).toBe(
        `Stopped watching ${target}: its directory was removed or renamed\n`,
      )
    })
  })
})
