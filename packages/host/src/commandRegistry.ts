import { hostText, type Text } from '@kharos/i18n'
import { parseCommand, type CommandInfo } from '@kharos/protocol/chatCommands'
import type { Sim } from '@kharos/sim-ts'

/** У консоли нет номера игрока. Ответ получает только вызывающий. */
export interface Caller {
  player?: number
  admin: boolean
  reply(text: Text): void
}

export interface HostCommand extends Omit<CommandInfo, 'help'> {
  help?: string
  admin?: boolean
  game?: boolean
  console?: boolean
  run(args: string[], rest: (skip: number) => string, caller: Caller): void
}

export interface CommandPlayers {
  readonly sim: Sim
  findPlayer(text: string | undefined, admin?: boolean): number | undefined
  nameOf(player: number): string
}

const syntax = (command: HostCommand) => `/${[command.name, ...command.args].join(' ')}`
export const usage = (command: HostCommand) => hostText('usage', { command: syntax(command) })

function available(command: HostCommand, admin: boolean, fromGame: boolean) {
  if (command.admin && !admin) return false
  return fromGame ? !command.console : !command.game
}

export function createCommandRegistry(local: boolean) {
  const commands = new Map<string, HostCommand>()
  const add = (command: HostCommand) => { commands.set(command.name, command) }

  add({
    name: 'help',
    args: [],
    run(_args, _rest, caller) {
      for (const command of commands.values()) {
        if (available(command, caller.admin, caller.player !== undefined)) {
          caller.reply(hostText('help', { command: syntax(command), name: command.name, help: command.help ?? '' }))
        }
      }
    },
  })

  function commandsFor(admin: boolean): CommandInfo[] {
    const list: CommandInfo[] = []
    for (const command of commands.values()) {
      if (!available(command, admin, true)) continue
      const { name, args, help = '', choices, secret } = command
      const info: CommandInfo = { name, args, help }
      if (choices) info.choices = choices
      if (secret && !local) info.secret = secret
      list.push(info)
    }
    return list
  }

  function runCommand(text: string, caller: Caller) {
    const parsed = parseCommand(text.startsWith('/') ? text : `/${text}`)
    if (!parsed?.name) return
    const command = commands.get(parsed.name)
    if (!command || !available(command, caller.admin, caller.player !== undefined)) {
      return caller.reply(hostText('noCommand', { name: parsed.name }))
    }
    command.run(parsed.args, parsed.rest, caller)
  }

  return { add, commandsFor, runCommand }
}
