import type { ActionResult, Plugin, ServerAPI } from '@signalk/server-api'
import { registerApi, type RouterLike } from './api.js'
import { buildSets, reconcile, reconcileFilled } from './model.js'
import { ConfigSchema, DEFAULT_RESEND_SECONDS } from './schema.js'
import { JsonStore } from './store.js'
import { BadValue, errorStatus, NotFound, setPath, Tracker } from './tracker.js'

const PLUGIN_ID = 'jerry-can-tracker'

/**
 * Values that only change when someone changes them: the server never treats
 * them as stale, whether or not the plugin sends them again.
 */
const EVENT_PATHS = ['capacity', 'currentVolume', 'currentLevel'] as const

export default function createPlugin(app: ServerAPI): Plugin {
  let tracker: Tracker | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let generation = 0

  const failed = (error: unknown): ActionResult => ({
    state: 'COMPLETED',
    statusCode: errorStatus(error),
    message: error instanceof Error ? error.message : String(error)
  })

  /**
   * Bad values are answered at once; a valid change answers PENDING and
   * completes once the new levels are saved.
   */
  const registerPut = (path: string, apply: (t: Tracker, value: unknown) => Promise<unknown>): void => {
    app.registerPutHandler('vessels.self', path, (_ctx, _path, value, callback) => {
      let pending: Promise<unknown>
      try {
        // Handlers cannot be removed; one left over from an earlier start
        // finds no running tracker or no set with that id.
        if (!tracker) throw new NotFound('the plugin is not running')
        pending = apply(tracker, value)
      } catch (error) {
        return failed(error)
      }
      pending.then(
        () => callback({ state: 'COMPLETED', statusCode: 200 }),
        (error: unknown) => callback(failed(error))
      )
      return { state: 'PENDING' }
    })
  }

  const plugin: Plugin = {
    id: PLUGIN_ID,
    name: 'Jerry Can Tracker',
    description: 'Sets of jerry cans as extra tanks in Signal K',
    schema: () => ConfigSchema,

    start(config: object) {
      const run = ++generation
      const { sets, errors } = buildSets((config as { sets?: unknown }).sets)
      for (const e of errors) app.error(e)
      const resend = resendSeconds((config as { resendInterval?: unknown }).resendInterval)
      const dir = app.getDataDirPath()
      const stores = { levels: new JsonStore(dir), filled: new JsonStore(dir, 'filled.json') }
      Promise.all([stores.levels.load(), stores.filled.load()])
        .then(async ([storedLevels, storedFilled]) => {
          if (run !== generation) return
          const levels = reconcile(sets, storedLevels)
          const filled = reconcileFilled(sets, levels, storedFilled)
          await stores.levels.save(levels)
          await stores.filled.save(filled)
          if (run !== generation) return
          const t = new Tracker(app, PLUGIN_ID, sets, levels, filled, stores)
          tracker = t
          for (const set of sets) {
            const base = setPath(set)
            registerPut(`${base}.currentLevel`, (tr, value) => {
              const s = tr.find(set.id)
              const level = typeof value === 'number' ? value : NaN
              if (!Number.isFinite(level) || level < 0 || level > 1) {
                throw new BadValue('currentLevel must be a ratio between 0 and 1')
              }
              return tr.setVolume(s.id, tr.view(s).capacity * level)
            })
            registerPut(`${base}.currentVolume`, (tr, value) => {
              if (typeof value !== 'number' || !Number.isFinite(value)) {
                throw new BadValue('currentVolume must be a number in m3')
              }
              return tr.setVolume(set.id, value * 1000)
            })
          }
          t.publish()
          if (resend > 0 && sets.length > 0) {
            timer = setInterval(() => {
              try {
                t.publish()
              } catch (error) {
                app.error(`Could not resend values: ${String(error)}`)
              }
            }, resend * 1000)
          }
          setMetadata(app, sets.map(setPath))
          const status = t.status()
          if (errors.length > 0) app.setPluginError(`${errors.join('; ')} | ${status}`)
          else app.setPluginStatus(status)
        })
        .catch((error: unknown) => {
          if (run === generation) app.setPluginError(`Could not load fill levels or dates: ${String(error)}`)
        })
    },

    stop() {
      generation++
      clearInterval(timer)
      timer = undefined
      tracker?.clear()
      tracker = undefined
    },

    registerWithRouter(router) {
      registerApi(router as unknown as RouterLike, () => tracker)
    }
  }
  return plugin
}

function resendSeconds(v: unknown): number {
  if (v === undefined) return DEFAULT_RESEND_SECONDS
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : DEFAULT_RESEND_SECONDS
}

function setMetadata(app: ServerAPI, bases: string[]): void {
  if (typeof app.setDefaultMetadata !== 'function') return // server < 2.30
  void (async () => {
    for (const base of bases) {
      for (const leaf of EVENT_PATHS) {
        try {
          await app.setDefaultMetadata(`${base}.${leaf}`, { updateContract: 'event' })
        } catch (error) {
          app.error(`Could not set metadata for ${base}.${leaf}: ${String(error)}`)
        }
      }
    }
  })()
}
