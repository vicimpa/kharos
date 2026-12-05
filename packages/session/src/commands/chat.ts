import { hostText, type Text } from '@kharos/i18n/messages'
import { PLAYER_ARG, type ChatLine, type ServerMessage } from '../protocol'
import type { createPlayerDirectory } from '../host/players'
import type { Recipient, Send } from '../replication/map'
import { usage, type HostCommand } from './registry'

const message = (line: ChatLine) => JSON.stringify({ type: 'chat', lines: [line] } satisfies ServerMessage)

/** Ответ на запрос конкретной вкладки, включая ошибки команд. */
export const reply = (send: Send) => (text: Text) => send(message({ player: 0, name: '', text, system: true }))

export function registerChat(
  add: (command: HostCommand) => void, directory: ReturnType<typeof createPlayerDirectory>,
  peers: ReadonlySet<Recipient>, serverName: string,
) {
  const { nameOf, isHidden, findPlayer } = directory
  const broadcast = (line: ChatLine) => {
    const out = message(line)
    for (const peer of peers) peer.send(out)
  }
  const notice = (player: number, text: Text) => broadcast({ player, name: nameOf(player), text, system: true })
  const serverSay = (text: string) => broadcast({ player: 0, name: serverName, text, system: true })
  const tell = (player: number, text: Text) => {
    for (const peer of peers) if (peer.player === player) reply(peer.send)(text)
  }

  add({
    name: 'list',
    args: [],
    run(_args, _rest, caller) {
      const present = [...new Set(Array.from(peers, peer => peer.player))]
      const here = present.filter((who) => !isHidden(who)).map(nameOf)
      caller.reply(here.length ? hostText('list', { count: here.length, names: here.join(', ') }) : hostText('listEmpty'))
      // Скрытых видит только администратор.
      if (!caller.admin) return
      const unseen = present.filter(isHidden).map(nameOf)
      if (unseen.length) caller.reply(hostText('listHidden', { names: unseen.join(', ') }))
    },
  })
  add({
    name: 'me',
    args: ['<action>'],
    game: true,
    run(_args, rest, caller) {
      const text = rest(0)
      const player = caller.player
      if (text && player !== undefined) broadcast({ player, name: '* ' + nameOf(player), text, system: true })
    },
  })
  add({
    name: 'msg',
    args: [PLAYER_ARG, '<text>'],
    game: true,
    run(args, rest, caller) {
      const to = findPlayer(args[0], caller.admin)
      const text = rest(1)
      if (to === undefined) return caller.reply(hostText('noPlayer', { name: args[0] ?? '' }))
      if (!text) return caller.reply(usage(this))
      const player = caller.player
      if (player === undefined) return
      const out = message({ player, name: nameOf(player), text, whisper: nameOf(to) })
      let delivered = false
      for (const peer of peers) {
        if (peer.player === to) delivered = true
        if (peer.player === to || peer.player === player) peer.send(out)
      }
      if (!delivered) caller.reply(hostText('notOnline', { name: nameOf(to) }))
    },
  })

  return { broadcast, notice, serverSay, tell }
}
