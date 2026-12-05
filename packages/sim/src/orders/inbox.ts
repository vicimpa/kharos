import type { Sim } from '../state'
import { withUnitSpace } from '../units/space'
import { apply } from './apply'
import type { Command } from './command'

/** Команды всех игроков до начала тика. Очереди с Shift живут отдельно у самих юнитов. */
export function createInbox() {
  let queue: { player: number; command: Command }[] = []

  /** Первая система тика: выполняет команды, накопившиеся с прошлого тика. */
  function flush(sim: Sim) {
    // Команда, посланная во время выполнения другой, дождётся следующего тика.
    if (!queue.length) return
    const pending = queue
    queue = []
    let at = 0
    while (at < pending.length) {
      const { player, command } = pending[at]
      if (command.type !== 'move') {
        at++
        apply(sim, player, command)
        continue
      }
      // Приказы идти меняют пути, но не места юнитов. Прочие команды могут менять и то и другое.
      withUnitSpace(sim, () => {
        do {
          const { player, command } = pending[at++]
          apply(sim, player, command)
        } while (pending[at]?.command.type === 'move')
      })
    }
  }

  return {
    flush,
    send(player: number, command: Command) {
      queue.push({ player, command })
    },
    discard(player: number) {
      queue = queue.filter(entry => entry.player !== player)
    },
  }
}
