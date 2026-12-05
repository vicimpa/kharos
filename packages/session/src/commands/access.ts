import { hostText } from '@kharos/i18n/messages'
import type { Recipient } from '../replication/map'
import type { Caller, HostCommand } from './registry'
import type { HostOptions } from '../host'

/** Сколько мс после неверного пароля администратора подключение не может попробовать снова. */
const ADMIN_LOCK = 3000

/** Состояние открытой вкладки. Два подключения одного игрока имеют собственные права и камеры. */
export interface Session extends Recipient {
  adminRetryAt: number
  viewsShown?: string
  close?: () => void
}

/** У консоли и прямого вызова host.command нет вкладки, даже если указан номер игрока. */
export type TabCaller = Caller & { tab?: Session }

interface Access {
  local: boolean
  clock(): number
  nameOf(player: number): string
  options: HostOptions
  sendCommands(peer: Session): void
  refresh(peer: Session): void
}

export function registerAccess(add: (command: HostCommand) => void, access: Access) {
  const { local, clock, nameOf, options, sendCommands, refresh } = access
  add({
    name: 'admin',
    args: [],
    secret: true,
    game: true,
    run(args, _rest, caller: TabCaller) {
      const peer = caller.tab
      if (!peer) return caller.reply(hostText('noCommand', { name: this.name }))
      // В локальной игре мир свой, и пароль не нужен.
      if (!local && !options.admin) return caller.reply(hostText('noAdminMode'))
      if (peer.mode !== 'player') return caller.reply(hostText('alreadyAdmin'))
      const now = clock()
      if (now < peer.adminRetryAt) return caller.reply(hostText('wait'))
      if (!local && args.join(' ') !== options.admin) {
        peer.adminRetryAt = now + ADMIN_LOCK
        options.log?.(`! неверный пароль администратора от ${nameOf(peer.player)}`)
        return caller.reply(hostText('wrongPassword'))
      }
      peer.mode = 'admin'
      sendCommands(peer)
      options.log?.(`! ${nameOf(peer.player)} — администратор`)
      caller.reply(hostText('adminOn'))
    },
  })
  add({
    name: 'logout',
    args: [],
    admin: true,
    game: true,
    run(_args, _rest, caller: TabCaller) {
      const peer = caller.tab
      if (!peer) return caller.reply(hostText('noCommand', { name: this.name }))
      const editing = peer.mode === 'editor'
      peer.mode = 'player'
      if (editing) refresh(peer)
      sendCommands(peer)
      caller.reply(hostText('adminOff'))
    },
  })
  add({
    name: 'editor',
    args: [],
    admin: true,
    game: true,
    run(_args, _rest, caller: TabCaller) {
      const peer = caller.tab
      if (!peer) return caller.reply(hostText('noCommand', { name: this.name }))
      const on = peer.mode !== 'editor'
      peer.mode = on ? 'editor' : 'admin'
      refresh(peer)
      caller.reply(hostText(on ? 'editorOn' : 'editorOff'))
      options.log?.(`! ${nameOf(peer.player)} ${on ? 'открыл' : 'закрыл'} редактор`)
    },
  })
}
