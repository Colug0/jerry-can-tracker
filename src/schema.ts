import { Type, type Static } from 'typebox'

/** Tank groups of the Signal K specification (`tanks.<kind>.<id>`). */
export const TANK_KINDS = [
  'fuel',
  'freshWater',
  'wasteWater',
  'blackWater',
  'lubrication',
  'gas',
  'ballast',
  'liveWell',
  'baitWell'
] as const
export type TankKind = (typeof TANK_KINDS)[number]

/** Values the specification allows for `tanks.<kind>.<id>.type`. */
export const FLUID_TYPES = [
  'diesel',
  'petrol',
  'fresh water',
  'lpg',
  'greywater',
  'blackwater',
  'holding',
  'liveWell',
  'baitWell',
  'ballast',
  'rum'
] as const

export const SET_ID_PATTERN = '^[A-Za-z0-9][A-Za-z0-9_]*$'

const CanSchema = Type.Object({
  name: Type.String({ title: 'Name', description: 'For example "Red 20 L"', default: 'Jerry can' }),
  capacity: Type.Number({ title: 'Capacity (litres)', exclusiveMinimum: 0, default: 20 }),
  count: Type.Optional(
    Type.Integer({
      title: 'Number of cans',
      description: 'How many identical cans of this kind the set has',
      minimum: 1,
      default: 1
    })
  )
})

const SetSchema = Type.Object({
  id: Type.String({
    title: 'Id',
    description:
      'Last part of the Signal K path, unique across all sets: letters, digits and _, not starting with _. "dieselCans" with kind "fuel" gives tanks.fuel.dieselCans, "1" gives tanks.fuel.1. Do not use the id of a tank a sensor already reports.',
    pattern: SET_ID_PATTERN
  }),
  name: Type.String({ title: 'Name', description: 'Shown in apps as the tank name, for example "Diesel jerry cans"' }),
  kind: Type.Enum([...TANK_KINDS], { title: 'Tank kind', default: 'fuel' }),
  fluid: Type.Optional(Type.Enum([...FLUID_TYPES], { title: 'Contents', description: 'Published as the tank type' })),
  cans: Type.Array(CanSchema, { title: 'Cans', minItems: 1 })
})

export const DEFAULT_RESEND_SECONDS = 10

export const ConfigSchema = Type.Object({
  resendInterval: Type.Optional(
    Type.Integer({
      title: 'Resend interval (seconds)',
      description:
        'Sends the values of all sets again at this interval, so apps that watch for fresh data do not mark them as stale. 0 sends them only when a level changes.',
      minimum: 0,
      default: DEFAULT_RESEND_SECONDS
    })
  ),
  sets: Type.Array(SetSchema, {
    title: 'Sets of jerry cans',
    description: 'Each set appears in Signal K as one tank with its total capacity and current volume',
    default: []
  })
})

export type CanConfig = Static<typeof CanSchema>
export type SetConfig = Static<typeof SetSchema>
export type Config = Static<typeof ConfigSchema>
