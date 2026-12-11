import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Pending writes per directory. Shared by all stores, because a plugin
 * restart creates a new store while the old one may still be writing, and
 * two writers on the same temporary file break the rename.
 */
const queues = new Map<string, Promise<void>>()

/**
 * Keeps a JSON file in the plugin's data directory, so fill levels and fill
 * dates survive restarts and plugin updates, and changing them does not
 * touch the plugin configuration (which would restart the plugin).
 */
export class JsonStore {
  constructor(
    private readonly dir: string,
    private readonly file = 'levels.json'
  ) {}

  /** Waits for pending writes in the directory, so a restart reads the latest data. */
  async load(): Promise<unknown> {
    await queues.get(this.dir)
    try {
      return JSON.parse(await readFile(join(this.dir, this.file), 'utf8')) as unknown
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw error
    }
  }

  /** Writes are queued and replace the file atomically. */
  save(value: unknown): Promise<void> {
    const data = JSON.stringify(value, null, 2)
    const run = async (): Promise<void> => {
      const tmp = join(this.dir, `${this.file}.tmp`)
      await writeFile(tmp, data, 'utf8')
      await rename(tmp, join(this.dir, this.file))
    }
    const next = (queues.get(this.dir) ?? Promise.resolve()).then(run, run)
    queues.set(
      this.dir,
      next.catch(() => {})
    )
    return next
  }
}
