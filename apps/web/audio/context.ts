import { SYNTH_RATE } from './bank/samples'

/** У браузеров без userActivation запоминаем нажатие кнопки на экране загрузки. */
let activated = false
export function markActivated() {
  activated = true
}

/** Браузер разрешает запуск после жеста. При переходе между меню и игрой звук можно включить сразу. */
export function onAudioGesture(start: () => void) {
  const events = ['pointerdown', 'pointerup', 'keydown'] as const
  for (const event of events) window.addEventListener(event, start)
  if (activated || navigator.userActivation?.hasBeenActive) start()
  return () => {
    for (const event of events) window.removeEventListener(event, start)
  }
}

/** Открывает контекст на частоте набора. Браузер без выбора частоты использует частоту устройства. */
export function createContext() {
  const Context = window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Context) return null
  try {
    return new Context({ sampleRate: SYNTH_RATE })
  } catch {
    return new Context()
  }
}
