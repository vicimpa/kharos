import { allied, alliesOf, breakAlliance, exitAlliance, offerAlliance } from '@kharos/sim-ts'
import { PLAYER_ARG } from '@kharos/protocol/chatCommands'
import { hostText, type Text } from '@kharos/i18n'
import { addCredits, pay } from '@kharos/sim-ts/economy'
import { usage, type CommandPlayers, type HostCommand } from './commandRegistry'

export function registerAllianceCommands(
  add: (command: HostCommand) => void,
  players: CommandPlayers,
  tell: (player: number, text: Text) => void,
) {
  const { findPlayer, nameOf } = players
  add({
    name: 'ally',
    args: [PLAYER_ARG],
    game: true,
    run(args, _rest, caller) {
      const { sim } = players
      const to = findPlayer(args.join(' '), caller.admin)
      if (to === undefined) return caller.reply(args.length ? hostText('noPlayer', { name: args.join(' ') }) : usage(this))
      const from = caller.player!
      const result = offerAlliance(sim, from, to)
      if (result === 'refused') return caller.reply(hostText(from === to ? 'allySelf' : 'noPlayer', { name: nameOf(to) }))
      if (result === 'fromMember') return caller.reply(hostText('allyNotHead'))
      if (result === 'toMember') return caller.reply(hostText('allyToMember', { name: nameOf(to) }))
      if (result === 'already') return caller.reply(hostText('allyAlready', { name: nameOf(to) }))
      if (result === 'pending') return caller.reply(hostText('allyPending', { name: nameOf(to) }))
      tell(from, hostText(result === 'allied' ? 'allyFormed' : 'allyOffered', { name: nameOf(to) }))
      tell(to, hostText(result === 'allied' ? 'allyFormed' : 'allyAsked', { name: nameOf(from) }))
    },
  })
  add({
    name: 'unally',
    args: [PLAYER_ARG],
    game: true,
    run(args, _rest, caller) {
      const { sim } = players
      const from = caller.player!
      const to = findPlayer(args.join(' '), caller.admin)
      if (args.length && to === undefined) return caller.reply(hostText('noPlayer', { name: args.join(' ') }))
      // Без имени (и по своему имени) — выйти из союза самому: рядовой выходит, глава распускает союз.
      if (to === undefined || to === from) {
        const group = alliesOf(sim, from)
        const result = exitAlliance(sim, from)
        if (result === 'nothing') return caller.reply(hostText('allyNoAlliance'))
        if (result === 'left') {
          tell(from, hostText('allyExited'))
          for (const member of group) tell(member, hostText('allyLeftBy', { name: nameOf(from) }))
        } else {
          tell(from, hostText('allyDissolved'))
          for (const member of group) tell(member, hostText('allyDissolvedBy', { name: nameOf(from) }))
        }
        return
      }
      const group = [from, ...alliesOf(sim, from)].filter((who) => who !== to)
      const result = breakAlliance(sim, from, to)
      if (result === 'nothing') return caller.reply(hostText('allyNothing', { name: nameOf(to) }))
      if (result === 'notHead') return caller.reply(hostText('allyKickNotHead'))
      if (result === 'kicked') {
        for (const member of group) tell(member, hostText('allyKicked', { name: nameOf(to) }))
        tell(to, hostText('allyKickedBy', { name: nameOf(from) }))
        return
      }
      tell(from, hostText(result === 'withdrawn' ? 'allyWithdrawn' : 'allyDeclined', { name: nameOf(to) }))
      if (result !== 'withdrawn') tell(to, hostText('allyDeclinedBy', { name: nameOf(from) }))
    },
  })
  add({
    name: 'give',
    args: [PLAYER_ARG, '<amount>'],
    game: true,
    run(args, _rest, caller) {
      const { sim } = players
      const to = findPlayer(args[0], caller.admin)
      const from = caller.player!
      const amount = Number(args[1])
      if (to === undefined) return caller.reply(hostText('noPlayer', { name: args[0] ?? '' }))
      if (to === from) return caller.reply(hostText('giveSelf'))
      if (!allied(sim, from, to)) return caller.reply(hostText('giveNoAlly', { name: nameOf(to) }))
      if (!Number.isSafeInteger(amount) || amount <= 0) return caller.reply(usage(this))
      if (!pay(sim, from, amount)) return caller.reply(hostText('giveShort', { amount }))
      addCredits(sim, to, amount)
      tell(from, hostText('giveSent', { name: nameOf(to), amount: Math.floor(amount) }))
      tell(to, hostText('giveGot', { name: nameOf(from), amount: Math.floor(amount) }))
    },
  })
}
