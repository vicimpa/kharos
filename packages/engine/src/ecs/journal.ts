type Change<Data = string> = [op: 'add' | 'set', entity: number, key: string, data: Data, cleared?: string[]]

/** Порядок хранилищ и следующий номер нужны для детерминированного продолжения игры. */
export type JournalOp =
  | [op: 'spawn', entity: number]
  | [op: 'destroy', entity: number]
  | Change
  | [op: 'remove', entity: number, key: string]
  | [op: 'next', next: number]
  | [op: 'order', key: string, entities: number[]]

export type ReplayOp = JournalOp | Change<object>

/** JSON пропускает undefined. Для частичной правки пропуск поля и его сброс означают разное. */
export function change(op: 'add' | 'set', entity: number, key: string, data: object): Change {
  const entry: Change = [op, entity, key, JSON.stringify(data)]
  for (const [field, value] of Object.entries(data)) {
    if (value === undefined) (entry[4] ??= []).push(field)
  }
  return entry
}

export function changeData([, , , data, cleared]: Change<string | object>): object {
  const fields = typeof data === 'string' ? JSON.parse(data) : { ...data }
  if (cleared) for (const field of cleared) fields[field] = undefined
  return fields
}
