import { hostText, type Text } from '@kharos/i18n/messages'
import type { Sim } from '@kharos/sim'
import { Owner, Silo } from '@kharos/sim/components'
import { defeatedPlayers, protectedPlayers } from '@kharos/sim/players'
import type { createPlayerDirectory } from './players'

type Notify = (player: number, text: Text) => void

/** Уведомления одного мира. При замене мира прежние пуски и поражения теряют смысл. */
export function createWorldNotices(
  sim: Sim, players: ReturnType<typeof createPlayerDirectory>, notice: Notify, tell: Notify,
) {
  const { names, nameOf, isHidden } = players
  const announced = new Set<number>()
  for (const who of defeatedPlayers(sim)) if (names.has(who)) announced.add(who)
  let launches = new Map<number, number>()
  let sheltered = protectedPlayers(sim)
  return {
    get sheltered(): ReadonlySet<number> { return sheltered },
    protectionChanged() {
      const current = protectedPlayers(sim)
      if (current.size === sheltered.size && [...current].every(who => sheltered.has(who))) return false
      sheltered = current
      return true
    },
    restarted(player: number) { announced.delete(player) },
    reportTransfers() {
      for (const event of sim.events) {
        if (event.type === 'gift') {
          tell(event.player, hostText('giftSent', { name: nameOf(event.to), units: event.units }))
          tell(event.to, hostText('giftGot', { name: nameOf(event.player), units: event.units }))
        } else if (event.type === 'ferryDeparted') {
          tell(event.player, hostText('ferrySent', { name: nameOf(event.to) }))
          tell(event.to, hostText('ferryComing', { name: nameOf(event.player) }))
        } else if (event.type === 'ferryArrived') {
          tell(event.player, hostText('ferryArrived', { name: nameOf(event.to) }))
          tell(event.to, hostText('ferryGot', { name: nameOf(event.player) }))
        }
      }
    },
    reportLaunches() {
      const current = new Map<number, number>()
      for (const [entity, silo, owner] of sim.world.query(Silo, Owner)) {
        if (silo.start < 0) continue
        current.set(entity, silo.start)
        if (launches.get(entity) !== silo.start && !isHidden(owner.player)) notice(owner.player, hostText('nukeLaunch'))
      }
      launches = current
    },
    reportDefeats() {
      const defeated = defeatedPlayers(sim)
      for (const who of names.keys()) {
        if (announced.has(who) || !defeated.has(who)) continue
        announced.add(who)
        if (!isHidden(who)) notice(who, hostText('defeated'))
      }
    },
  }
}
