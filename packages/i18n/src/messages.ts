type HostKey = keyof typeof import('../locales/ru.json')['host']

export type Params = Record<string, string | number>
export type HostText = readonly [id: string, params?: Params]
/** Игрок отправляет текст, хост — ключ для перевода на стороне получателя. */
export type Text = string | HostText

export const hostText = (id: HostKey, params?: Params): HostText => (params ? [id, params] : [id])
