import type { Entity } from '@kharos/engine/ecs'
import { Attached, Building, Owner, Position, Unit } from '@kharos/sim/components'
import { creditsOf } from '@kharos/sim/economy'
import { erase, putUnit, setCredits, setHealth } from '@kharos/sim/editor'
import { defeatedPlayers } from '@kharos/sim/players'
import { UNIT_TYPES, type UnitType, flies, freeTilesNear } from '@kharos/sim/units'
import { PLAYER_ARG } from '../protocol'
import { hostText } from '@kharos/i18n/messages'
import { usage, type Caller, type CommandPlayers, type HostCommand } from './registry'

const MAX_SPAWN_COUNT = 50

interface WorldCommands extends CommandPlayers {
  names: ReadonlyMap<number, string>
  onlinePlayers(): ReadonlySet<number>
  restart(player: number): boolean
  sendExplored(player: number): void
  logger: { log?(text: string): void }
}

export function registerWorldCommands(add: (command: HostCommand) => void, players: WorldCommands) {
  const { names, findPlayer, nameOf, onlinePlayers, restart, logger } = players
  add({
    name: 'credits',
    args: [PLAYER_ARG, '<amount>'],
    admin: true,
    run(args, _rest, caller) {
      const { sim } = players
      const who = findPlayer(args[0])
      const amount = Number(args[1])
      if (who === undefined) return caller.reply(hostText('noPlayer', { name: args[0] ?? '' }))
      if (!Number.isFinite(amount)) return caller.reply(usage(this))
      const relative = /^[+-]/.test(args[1])
      setCredits(sim, who, relative ? creditsOf(sim, who) + amount : amount)
      caller.reply(hostText('creditsNow', { name: nameOf(who), credits: creditsOf(sim, who) }))
      logger.log?.(`! кредиты ${nameOf(who)}: ${creditsOf(sim, who)}`)
    },
  })

  const target = (arg: string | undefined, caller: Caller) => {
    const who = arg === undefined ? caller.player : findPlayer(arg)
    if (who === undefined) caller.reply(arg === undefined ? hostText('needPlayer') : hostText('noPlayer', { name: arg }))
    return who
  }
  /** Имущество выбранных игроков за один обход. Порядок игроков и сущностей сохраняется в массовых командах. */
  const ownedBy = (owners: Iterable<number>) => {
    const groups = new Map<number, { player: number; units: Entity[]; buildings: Entity[] }>()
    for (const player of owners) groups.set(player, { player, units: [], buildings: [] })
    const { world } = players.sim
    for (const [entity, owner] of world.query(Owner)) {
      const group = groups.get(owner.player)
      // Турель уходит вместе с носителем.
      if (!group || world.has(entity, Attached)) continue
      if (world.has(entity, Unit)) group.units.push(entity)
      else if (world.has(entity, Building)) group.buildings.push(entity)
    }
    return groups.values()
  }
  /** Середина базы игрока: среднее его зданий, а без них — юнитов. */
  const baseOf = (who: number) => {
    const [{ units, buildings }] = ownedBy([who])
    const entities = buildings.length ? buildings : units
    if (!entities.length) return
    let x = 0
    let y = 0
    for (const entity of entities) {
      const position = players.sim.world.get(entity, Position)!
      x += position.x
      y += position.y
    }
    return { x: Math.floor(x / entities.length), y: Math.floor(y / entities.length) }
  }

  add({
    name: 'players',
    args: [],
    admin: true,
    run(_args, _rest, caller) {
      const { sim } = players
      const here = onlinePlayers()
      const defeated = defeatedPlayers(sim)
      for (const { player: who, units, buildings } of ownedBy(names.keys())) {
        const state = defeated.has(who) ? 'playerDefeated' : here.has(who) ? 'playerOnline' : 'playerOffline'
        caller.reply(hostText(state, { number: who, name: nameOf(who), credits: creditsOf(sim, who), units: units.length, buildings: buildings.length }))
      }
    },
  })
  add({
    name: 'spawn',
    args: ['<unit>', '[count]', `[${PLAYER_ARG.slice(1, -1)}]`],
    choices: [UNIT_TYPES, null, null],
    admin: true,
    run(args, _rest, caller) {
      const { sim } = players
      const type = args[0] as UnitType
      if (!UNIT_TYPES.includes(type)) return caller.reply(hostText('unitTypes', { list: UNIT_TYPES.join(', ') }))
      const count = Math.min(MAX_SPAWN_COUNT, Math.max(1, Math.floor(Number(args[1] ?? 1)) || 1))
      const who = target(args[2], caller)
      if (who === undefined) return
      const base = baseOf(who)
      if (!base) return caller.reply(hostText('noBase', { name: nameOf(who), number: who }))
      const tiles = freeTilesNear(sim, base.x, base.y, count, 2, undefined, flies(type))
      let made = 0
      for (let i = 0; i + 1 < tiles.length; i += 2) if (putUnit(sim, type, tiles[i], tiles[i + 1], who)) made++
      caller.reply(`${nameOf(who)}: ${type} × ${made}`)
      logger.log?.(`! spawn ${type} × ${made} → ${nameOf(who)}`)
    },
  })
  add({
    name: 'killunits',
    args: [`${PLAYER_ARG.slice(0, -1)}|all>`],
    admin: true,
    run(args, _rest, caller) {
      const { sim } = players
      const all = args[0]?.toLowerCase() === 'all'
      const who = all ? undefined : target(args[0], caller)
      if (!all && who === undefined) return
      let count = 0
      for (const { units } of ownedBy(all ? names.keys() : [who!])) {
        for (const entity of units) erase(sim, entity)
        count += units.length
      }
      caller.reply(hostText('unitsRemoved', { count }))
      logger.log?.(`! killunits ${all ? 'all' : nameOf(who!)}: ${count}`)
    },
  })
  add({
    name: 'heal',
    args: [PLAYER_ARG],
    admin: true,
    run(args, _rest, caller) {
      const { sim } = players
      const who = target(args[0], caller)
      if (who === undefined) return
      const [{ units, buildings }] = ownedBy([who])
      for (const entity of [...units, ...buildings]) setHealth(sim, entity, 1)
      caller.reply(hostText('healed', { name: nameOf(who), count: units.length + buildings.length }))
    },
  })
  add({
    name: 'reset',
    args: [PLAYER_ARG],
    admin: true,
    run(args, _rest, caller) {
      const who = target(args[0], caller)
      if (who === undefined) return
      if (!restart(who)) return caller.reply(hostText('noStartingSite'))
      caller.reply(hostText('restarted', { name: nameOf(who) }))
      logger.log?.(`! reset ${nameOf(who)}`)
    },
  })
  add({
    name: 'reveal',
    args: [PLAYER_ARG],
    admin: true,
    run(args, _rest, caller) {
      const { sim } = players
      const who = target(args[0], caller)
      if (who === undefined) return
      // Один отрезок «разведано» длиннее любой карты: explore обрежет его по её краю.
      sim.vision.explore(who, [0, 2 ** 31])
      players.sendExplored(who)
      caller.reply(hostText('revealed', { name: nameOf(who) }))
    },
  })
}
