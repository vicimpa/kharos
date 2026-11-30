/**
 * Команды чата: строка, начатая с «/», — не сообщение, а команда хосту. Список команд хост шлёт клиенту сам (у
 * администратора он длиннее), а клиент по нему дописывает команду и её аргументы, см. complete.
 */

import { commandHelp, commandLabel } from '@kharos/i18n/catalog'

import { PLAYER_ARG, commandWords, quoteName, type CommandInfo } from './commandSyntax'

export { PLAYER_ARG, parseCommand, quoteName, type CommandInfo } from './commandSyntax'

/** Подсказка дополнения: что подставить в строку целиком и что показать. */
export interface Completion {
  text: string
  label: string
  help: string
}

/** Команда с аргументами, как она показана игроку. */
const labelOf = (command: CommandInfo) => commandLabel([`/${command.name}`, ...command.args].join(' '))

/**
 * Дополнения для набранного: пока набирается имя команды — подходящие команды, дальше — ники для аргумента
 * «<player>». Ник с пробелом дописывается в кавычках.
 */
export function complete(draft: string, commands: readonly CommandInfo[], names: readonly string[]): Completion[] {
  if (!draft.startsWith('/')) return []
  // Последнее слово — то, что дописывается; открытая кавычка значит, что оно ещё набирается.
  const words = Array.from(commandWords(draft.slice(1)), match => match[0])
  if (draft.endsWith(' ') && (draft.match(/"/g)?.length ?? 0) % 2 === 0) words.push('')
  if (!words.length) words.push('')
  if (words.length === 1) {
    const typed = words[0].toLowerCase()
    return commands
      .filter((command) => command.name.startsWith(typed))
      .map((command) => ({ text: `/${command.name} `, label: labelOf(command), help: commandHelp(command.name, command.help) }))
  }
  const command = commands.find((item) => item.name === words[0].toLowerCase())
  if (!command) return []
  const index = words.length - 2
  const arg = command.args[index]
  const head = draft.slice(0, draft.length - words.at(-1)!.length)
  const typed = words.at(-1)!.replace(/"/g, '').toLowerCase()
  const choices = command.choices?.[index]
  if (choices) {
    return choices.filter((choice) => choice.toLowerCase().startsWith(typed)).map((choice) => ({ text: `${head}${choice} `, label: choice, help: commandLabel(arg ?? '') }))
  }
  if (arg !== PLAYER_ARG) return arg ? [{ text: draft, label: labelOf(command), help: commandHelp(command.name, command.help) }] : []
  return names
    .filter((name) => name.toLowerCase().startsWith(typed))
    .map((name) => ({ text: `${head}${quoteName(name)} `, label: name, help: commandHelp(command.name, command.help) }))
}
