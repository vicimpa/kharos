type Channel = 'u8' | 'u16' | 'u32' | 'f32' | 'f64'

type LayerSpec = {
  scope: 'world' | 'player'
  save?: boolean
  send?: boolean
  remember?: boolean
  allies?: boolean
  about?: string
} & (
  | { shape: 'grid'; channels: readonly Channel[] }
  | { shape: 'items'; cell: number; fields: Record<string, Channel> }
)

export const layers = {
  land: {
    about: 'Земля: байты тайла, как их хранит terrain.ts (тип, биом и ярус, кромка, барханы). Правки карты игроки узнают, только увидев.',
    scope: 'world',
    shape: 'grid',
    channels: ['u8', 'u8', 'u8', 'u8'],
    save: true,
    remember: true,
  },
  paving: {
    about: 'Готовое покрытие тайла: код вида и хозяина (paveCode в paved.ts), 0 — нет. Чужое покрытие игрок узнаёт, только увидев.',
    scope: 'world',
    shape: 'grid',
    channels: ['u16'],
    save: true,
    remember: true,
  },
  occupancy: {
    about: 'Какое здание занимает тайл: номер сущности, 0 — свободен. Выводится из зданий: не сохраняется и не шлётся.',
    scope: 'world',
    shape: 'grid',
    channels: ['u32'],
    send: false,
  },
  sight: {
    about: 'Что игрок видит сейчас: 1 — виден. Считается по его и союзным юнитам, зданиям и вспышкам радаров; не сохраняется.',
    scope: 'player',
    shape: 'grid',
    channels: ['u8'],
    allies: true,
  },
  explored: {
    about: 'Что игрок разведал: 1 — бывал в виду. Карта, раз открытая, остаётся открытой.',
    scope: 'player',
    shape: 'grid',
    channels: ['u8'],
    save: true,
  },
  deposits: {
    about: 'Месторождения: вид (номер в DEPOSIT_TYPES) и остаток запаса. Выработанное и новое на смену ему игрок узнаёт, только увидев место: до тех пор помнит прежнее.',
    scope: 'world',
    shape: 'items',
    cell: 40,
    fields: { kind: 'u8', reserve: 'f64' },
    save: true,
    remember: true,
  },
  traces: {
    about: 'Следы на земле: колея, гарь, прожог, остов (kind по порядку TRACE_LIFE в traces.ts), когда оставлены и чьи. Живут свой срок, не сохраняются; игрок видит их только в обзоре.',
    scope: 'world',
    shape: 'items',
    cell: 16,
    fields: {
      id: 'u32',
      tick: 'u32',
      kind: 'u8',
      entity: 'u32',
      type: 'u16',
      facing: 'f64',
      player: 'u16',
      size: 'f64',
    },
  },
} as const satisfies Record<string, LayerSpec>
