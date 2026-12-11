import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ActionHandler, ActionResult, Plugin, ServerAPI } from '@signalk/server-api'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import createPlugin from '../src/index.js'
import { localDate } from '../src/model.js'
import { JsonStore } from '../src/store.js'

type Handler = (req: { params?: Record<string, string>; body?: unknown }, res: FakeRes) => void
interface FakeRes {
  code: number
  data: unknown
  status(code: number): FakeRes
  json(value: unknown): void
}

interface Fake {
  app: ServerAPI
  statuses: string[]
  errors: string[]
  deltas: Array<{ updates: Array<{ values: Array<{ path: string; value: unknown }> }> }>
  puts: Map<string, ActionHandler>
  meta: Map<string, unknown>
  routes: Map<string, { access: string; handler: Handler }>
}

function fakeApp(dir: string): Fake {
  const f: Fake = {
    app: undefined as unknown as ServerAPI,
    statuses: [],
    errors: [],
    deltas: [],
    puts: new Map(),
    meta: new Map(),
    routes: new Map()
  }
  f.app = {
    getDataDirPath: () => dir,
    setPluginStatus: (m: string) => f.statuses.push(m),
    setPluginError: (m: string) => f.errors.push(m),
    error: (m: string) => f.errors.push(m),
    debug: () => {},
    handleMessage: (_id: string, delta: Fake['deltas'][number]) => f.deltas.push(delta),
    registerPutHandler: (_ctx: string, path: string, handler: ActionHandler) => f.puts.set(path, handler),
    setDefaultMetadata: async (path: string, meta: unknown) => {
      f.meta.set(path, meta)
      return true
    }
  } as unknown as ServerAPI
  return f
}

function fakeRouter(f: Fake) {
  const reg = (access: string) => ({
    get: (p: string, h: Handler) => f.routes.set(`GET ${p}`, { access, handler: h }),
    post: (p: string, h: Handler) => f.routes.set(`POST ${p}`, { access, handler: h })
  })
  return { ...reg('admin'), access: (level: string) => reg(level) }
}

/** Calls a route and resolves once it has answered. */
function call(f: Fake, route: string, params: Record<string, string> = {}, body?: unknown): Promise<FakeRes> {
  const r = f.routes.get(route)
  if (!r) throw new Error(`no route ${route}`)
  return new Promise((resolve) => {
    const res: FakeRes = {
      code: 200,
      data: undefined,
      status(code) {
        this.code = code
        return this
      },
      json(value) {
        this.data = value
        resolve(this)
      }
    }
    r.handler({ params, body }, res)
  })
}

/** Sends a PUT and resolves with the final result (after PENDING, the callback's). */
async function put(f: Fake, path: string, value: unknown): Promise<ActionResult> {
  const handler = f.puts.get(path)
  if (!handler) throw new Error(`no PUT handler for ${path}`)
  let done: (r: ActionResult) => void = () => {}
  const later = new Promise<ActionResult>((resolve) => (done = resolve))
  const first = handler('vessels.self', path, value, done)
  return first.state === 'PENDING' ? later : first
}

function latest(f: Fake): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const d of f.deltas) for (const u of d.updates) for (const v of u.values) out[v.path] = v.value
  return out
}

const config = {
  sets: [
    {
      id: 'dieselCans',
      name: 'Diesel jerry cans',
      kind: 'fuel',
      fluid: 'diesel',
      cans: [
        { name: '20 L', capacity: 20, count: 2 },
        { name: '5 L', capacity: 5 }
      ]
    },
    { id: 'petrolCans', name: 'Petrol', kind: 'fuel', fluid: 'petrol', cans: [{ name: 'Red', capacity: 10 }] }
  ]
}

let dir: string
let f: Fake
let plugin: Plugin

async function start(cfg: object = config): Promise<void> {
  plugin = createPlugin(f.app)
  plugin.registerWithRouter?.(fakeRouter(f) as never)
  const before = f.statuses.length + f.errors.length
  plugin.start(cfg, () => {})
  await vi.waitFor(() => {
    if (f.statuses.length + f.errors.length === before) throw new Error('not started')
  })
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jct-'))
  f = fakeApp(dir)
})
afterEach(async () => {
  plugin?.stop()
  vi.useRealTimers()
  // load() waits for writes still queued, which would otherwise race the rm
  await new JsonStore(dir).load().catch(() => {})
  await rm(dir, { recursive: true, force: true })
})

describe('plugin', () => {
  it('publishes each set as a tank in SI units', async () => {
    await start()
    const v = latest(f)
    expect(v['tanks.fuel.dieselCans.name']).toBe('Diesel jerry cans')
    expect(v['tanks.fuel.dieselCans.type']).toBe('diesel')
    expect(v['tanks.fuel.dieselCans.capacity']).toBeCloseTo(0.045)
    expect(v['tanks.fuel.dieselCans.currentVolume']).toBe(0)
    expect(v['tanks.fuel.dieselCans.currentLevel']).toBe(0)
    expect(v['tanks.fuel.petrolCans.capacity']).toBeCloseTo(0.01)
    expect(Object.keys(v).some((p) => p.includes('cans.'))).toBe(false)
    expect(f.statuses.at(-1)).toBe('Diesel jerry cans: 0 of 45 L · Petrol: 0 of 10 L')
    await vi.waitFor(() => expect(f.meta.get('tanks.fuel.dieselCans.currentLevel')).toEqual({ updateContract: 'event' }))
  })

  it('accepts a PUT on currentVolume and fills cans in order', async () => {
    await start()
    const first = f.puts.get('tanks.fuel.dieselCans.currentVolume')!('vessels.self', 'x', 0.03, () => {})
    expect(first).toEqual({ state: 'PENDING' })
    expect(await put(f, 'tanks.fuel.dieselCans.currentVolume', 0.03)).toMatchObject({ state: 'COMPLETED', statusCode: 200 })
    expect(latest(f)['tanks.fuel.dieselCans.currentVolume']).toBeCloseTo(0.03)
    const view = (await call(f, 'GET /api/sets/:id', { id: 'dieselCans' })).data as { cans: Array<{ level: number }> }
    expect(view.cans.map((c) => c.level)).toEqual([1, 0.5, 0])
  })

  it('accepts a PUT on currentLevel and rejects out-of-range values', async () => {
    await start()
    const level = 'tanks.fuel.petrolCans.currentLevel'
    expect(await put(f, level, 0.5)).toMatchObject({ statusCode: 200 })
    expect(latest(f)['tanks.fuel.petrolCans.currentVolume']).toBeCloseTo(0.005)
    // bad values are answered at once, without PENDING
    expect(f.puts.get(level)!('vessels.self', level, 1.5, () => {})).toMatchObject({ state: 'COMPLETED', statusCode: 400 })
    expect(await put(f, level, 'full')).toMatchObject({ statusCode: 400 })
    expect(await put(f, 'tanks.fuel.petrolCans.currentVolume', 0.02)).toMatchObject({ statusCode: 400 })
  })

  it('runs a set with a numeric id', async () => {
    await start({ sets: [{ ...config.sets[1], id: '1' }] })
    expect(latest(f)['tanks.fuel.1.capacity']).toBeCloseTo(0.01)
    expect(await put(f, 'tanks.fuel.1.currentLevel', 1)).toMatchObject({ statusCode: 200 })
    expect(latest(f)['tanks.fuel.1.currentVolume']).toBeCloseTo(0.01)
    const res = await call(f, 'POST /api/sets/:id/empty', { id: '1' })
    expect(res.data).toMatchObject({ id: '1', path: 'tanks.fuel.1', volume: 0 })
  })

  it('serves the webapp API with the right access levels', async () => {
    await start()
    expect(f.routes.get('GET /api/sets')!.access).toBe('readonly')
    expect(f.routes.get('POST /api/sets/:id/cans/:key')!.access).toBe('readwrite')

    let res = await call(f, 'POST /api/sets/:id/fill', { id: 'dieselCans' })
    expect(res.data).toMatchObject({ volume: 45, level: 1 })
    res = await call(f, 'POST /api/sets/:id/cans/:key', { id: 'dieselCans', key: '1-0' }, { level: 0 })
    expect(res.data).toMatchObject({ volume: 40 })
    res = await call(f, 'POST /api/sets/:id/volume', { id: 'dieselCans' }, { volume: 12 })
    expect(res.data).toMatchObject({ volume: 12 })
    res = await call(f, 'POST /api/sets/:id/empty', { id: 'dieselCans' })
    expect(res.data).toMatchObject({ volume: 0 })

    expect((await call(f, 'POST /api/sets/:id/fill', { id: 'nope' })).code).toBe(404)
    expect((await call(f, 'POST /api/sets/:id/cans/:key', { id: 'dieselCans', key: '7-0' }, { level: 1 })).code).toBe(404)
    expect((await call(f, 'POST /api/sets/:id/cans/:key', { id: 'dieselCans', key: '0-0' }, { level: 2 })).code).toBe(400)
    expect((await call(f, 'POST /api/sets/:id/volume', { id: 'dieselCans' }, { volume: 46 })).code).toBe(400)
  })

  it('applies concurrent changes one after another', async () => {
    await start()
    const results = await Promise.all([
      call(f, 'POST /api/sets/:id/cans/:key', { id: 'dieselCans', key: '0-0' }, { level: 1 }),
      call(f, 'POST /api/sets/:id/cans/:key', { id: 'dieselCans', key: '0-1' }, { level: 1 }),
      call(f, 'POST /api/sets/:id/cans/:key', { id: 'dieselCans', key: '1-0' }, { level: 0.5 })
    ])
    expect(results.map((r) => (r.data as { volume: number }).volume)).toEqual([20, 40, 42.5])
    const saved = JSON.parse(await readFile(join(dir, 'levels.json'), 'utf8'))
    expect(saved.dieselCans).toEqual({ '0-0': 1, '0-1': 1, '1-0': 0.5 })
  })

  it('reports a failed save and keeps the old level', async () => {
    await start()
    const save = vi.spyOn(JsonStore.prototype, 'save').mockRejectedValue(new Error('disk full'))
    try {
      const res = await call(f, 'POST /api/sets/:id/fill', { id: 'dieselCans' })
      expect(res.code).toBe(500)
      expect(res.data).toEqual({ error: 'could not save the fill levels; nothing was changed' })
      expect(await put(f, 'tanks.fuel.dieselCans.currentVolume', 0.01)).toMatchObject({ statusCode: 500 })
      expect(latest(f)['tanks.fuel.dieselCans.currentVolume']).toBe(0)
      expect(((await call(f, 'GET /api/sets/:id', { id: 'dieselCans' })).data as { volume: number }).volume).toBe(0)
      expect(f.errors.at(-1)).toContain('disk full')
    } finally {
      save.mockRestore()
    }
  })

  it('keeps fill levels across restarts and config changes', async () => {
    await start()
    await call(f, 'POST /api/sets/:id/fill', { id: 'dieselCans' })
    const saved = JSON.parse(await readFile(join(dir, 'levels.json'), 'utf8'))
    expect(saved.dieselCans['0-0']).toBe(1)
    plugin.stop()

    const changed = structuredClone(config)
    changed.sets[0].cans.push({ name: 'New', capacity: 10 })
    f.deltas = []
    await start(changed)
    const v = latest(f)
    expect(v['tanks.fuel.dieselCans.capacity']).toBeCloseTo(0.055)
    expect(v['tanks.fuel.dieselCans.currentVolume']).toBeCloseTo(0.045)
    expect((await lstat(join(dir, 'levels.json.tmp')).catch(() => undefined)) === undefined).toBe(true)
  })

  it('reports invalid sets but runs the valid ones', async () => {
    await start({ sets: [config.sets[0], { id: 'bad id', name: 'Bad', kind: 'fuel', cans: [] }] })
    await vi.waitFor(() => expect(f.errors.at(-1)).toContain('Diesel jerry cans: 0 of 45 L'))
    expect(f.errors.at(-1)).toContain('invalid id')
    expect(latest(f)['tanks.fuel.dieselCans.capacity']).toBeCloseTo(0.045)
  })

  it('clears its values on stop, so a removed set does not look current', async () => {
    await start()
    await call(f, 'POST /api/sets/:id/fill', { id: 'petrolCans' })
    plugin.stop()
    const v = latest(f)
    expect(v['tanks.fuel.petrolCans.currentVolume']).toBeNull()
    expect(v['tanks.fuel.dieselCans.capacity']).toBeNull()
    await start({ sets: [config.sets[0]] })
    const after = latest(f)
    expect(after['tanks.fuel.petrolCans.currentVolume']).toBeNull()
    expect(after['tanks.fuel.dieselCans.capacity']).toBeCloseTo(0.045)
  })

  it('drops changes still queued when the plugin stops', async () => {
    await start()
    const first = call(f, 'POST /api/sets/:id/fill', { id: 'dieselCans' })
    const second = call(f, 'POST /api/sets/:id/fill', { id: 'petrolCans' })
    plugin.stop()
    expect((await first).code).toBe(404)
    expect((await second).code).toBe(404)
    const saved = JSON.parse(await readFile(join(dir, 'levels.json'), 'utf8'))
    expect(saved).toEqual({ dieselCans: { '0-0': 0, '0-1': 0, '1-0': 0 }, petrolCans: { '0-0': 0 } })
  })

  it('answers 503 and rejects PUTs while stopped', async () => {
    await start()
    plugin.stop()
    expect((await call(f, 'GET /api/sets')).code).toBe(503)
    expect(await put(f, 'tanks.fuel.dieselCans.currentVolume', 0)).toMatchObject({ statusCode: 404 })
  })

  it('resends all values at the configured interval and stops on stop', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await start({ ...config, resendInterval: 30 })
    const sent = f.deltas.length
    vi.advanceTimersByTime(29_000)
    expect(f.deltas.length).toBe(sent)
    vi.advanceTimersByTime(1_000)
    expect(f.deltas.length).toBe(sent + 1)
    const paths = f.deltas.at(-1)!.updates[0].values.map((v) => v.path)
    expect(paths).toContain('tanks.fuel.dieselCans.currentLevel')
    expect(paths).toContain('tanks.fuel.petrolCans.name')
    plugin.stop()
    const stopped = f.deltas.length
    vi.advanceTimersByTime(120_000)
    expect(f.deltas.length).toBe(stopped)
  })

  it('resends every 10 s by default and not at all with 0', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await start()
    let sent = f.deltas.length
    vi.advanceTimersByTime(10_000)
    expect(f.deltas.length).toBe(sent + 1)
    plugin.stop()
    await start({ ...config, resendInterval: 0 })
    sent = f.deltas.length
    vi.advanceTimersByTime(120_000)
    expect(f.deltas.length).toBe(sent)
  })

  it('dates cans when they are filled and keeps the dates across restarts', async () => {
    // A fixed clock, so the test cannot cross midnight; timers stay real.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 11, 12) })
    await start()
    const today = localDate()
    expect(today).toBe('2026-12-11')
    let res = await call(f, 'POST /api/sets/:id/cans/:key', { id: 'dieselCans', key: '0-0' }, { level: 1, filled: '2026-11-20' })
    let cans = (res.data as { cans: Array<{ key: string; filled?: string }> }).cans
    expect(cans.find((c) => c.key === '0-0')!.filled).toBe('2026-11-20')
    expect(cans.find((c) => c.key === '0-1')!.filled).toBeUndefined()

    // topping up keeps the date, new fuel in an empty can is dated today
    await call(f, 'POST /api/sets/:id/volume', { id: 'dieselCans' }, { volume: 30 })
    res = await call(f, 'GET /api/sets/:id', { id: 'dieselCans' })
    cans = (res.data as { cans: Array<{ key: string; filled?: string }> }).cans
    expect(cans.map((c) => c.filled)).toEqual(['2026-11-20', today, undefined])

    // a PUT follows the same rules, emptying clears the date
    expect(await put(f, 'tanks.fuel.dieselCans.currentVolume', 0.02)).toMatchObject({ statusCode: 200 })
    res = await call(f, 'GET /api/sets/:id', { id: 'dieselCans' })
    cans = (res.data as { cans: Array<{ key: string; filled?: string }> }).cans
    expect(cans.map((c) => c.filled)).toEqual(['2026-11-20', undefined, undefined])

    res = await call(f, 'POST /api/sets/:id/fill', { id: 'petrolCans' }, { filled: '2026-12-01' })
    expect((res.data as { cans: Array<{ filled?: string }> }).cans[0].filled).toBe('2026-12-01')

    const saved = JSON.parse(await readFile(join(dir, 'filled.json'), 'utf8'))
    expect(saved).toEqual({ dieselCans: { '0-0': '2026-11-20' }, petrolCans: { '0-0': '2026-12-01' } })
    plugin.stop()
    await start()
    res = await call(f, 'GET /api/sets/:id', { id: 'petrolCans' })
    expect((res.data as { cans: Array<{ filled?: string }> }).cans[0].filled).toBe('2026-12-01')
  })

  it('rejects an invalid fill date and changes nothing', async () => {
    await start()
    for (const filled of ['2026-02-30', '11.12.2026', 5]) {
      const res = await call(f, 'POST /api/sets/:id/cans/:key', { id: 'petrolCans', key: '0-0' }, { level: 1, filled })
      expect(res.code).toBe(400)
    }
    expect((await call(f, 'POST /api/sets/:id/fill', { id: 'petrolCans' }, { filled: 'today' })).code).toBe(400)
    const res = await call(f, 'GET /api/sets/:id', { id: 'petrolCans' })
    expect(res.data).toMatchObject({ volume: 0 })
  })

  it('starts with a corrupt levels file reported as an error', async () => {
    await writeFile(join(dir, 'levels.json'), '{nope', 'utf8')
    await start()
    expect(f.errors.at(-1)).toContain('Could not load fill levels')
  })
})
