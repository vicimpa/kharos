/** Команда, какой её знает клиент: имя без «/», аргументы и что делает. */
export interface CommandInfo {
  name: string
  /** Аргументы: «<player>» дописывается ником, остальное — подсказка. По сети идут так, а игроку показаны на его языке, см. commandLabel. */
  args: string[]
  /** Что делает команда, если её нет в словаре: команды самого хоста клиент описывает по имени, см. commandHelp. */
  help: string
  /** Чем дописываются аргументы, по их порядку: например, виды юнитов. Аргумент «<player>» дописывается ником и без них. */
  choices?: (readonly string[] | null)[]
  /** Команда ждёт пароль: клиент спрашивает его скрытым полем и шлёт /name <пароль>, в строке чата его не видно. */
  secret?: true
}

/** Аргумент, который дописывается ником игрока. */
export const PLAYER_ARG = '<player>'

/** Слова строки: через пробел, а в двойных кавычках — вместе с пробелами, как ник «Игрок 3». */
const WORD = /"([^"]*)"?|(\S+)/g
export const commandWords = (text: string) => text.matchAll(WORD)

/** Ник как аргумент команды: с пробелом — в кавычках. */
export const quoteName = (name: string) => (name.includes(' ') ? `"${name}"` : name)

/**
 * Разбирает строку чата: команда, её аргументы и rest(n) — текст после n аргументов как есть, с кавычками и
 * пробелами, для команд, у которых последний аргумент — сообщение. Не команда — undefined.
 */
export function parseCommand(text: string): { name: string; args: string[]; rest(skip: number): string } | undefined {
  if (!text.startsWith('/')) return undefined
  const body = text.slice(1)
  const [name = '', ...args] = Array.from(commandWords(body), match => match[1] ?? match[2])
  const rest = (skip: number) => {
    const pattern = new RegExp(`^\\s*(?:(?:${WORD.source})\\s+){${skip + 1}}`)
    const match = body.match(pattern)
    return match ? body.slice(match[0].length).trim() : ''
  }
  return { name: name.toLowerCase(), args, rest }
}
