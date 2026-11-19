// Оболочка приложения: игровые сцены рисуются на WebGL-холсте, окна и HUD монтируются над ним в DOM.

import { markActivated } from '../audio/audio'
import { loadSounds } from '../audio/loadSounds'
import { loadArt } from '../game/loadArt'
import { stage } from '../game/stage'
import { warmUp } from '../game/warmUp'
import { t } from '@kharos/i18n'
import { DEFAULT_SETTINGS } from '@kharos/shared/settings'
import { launchFromAddress, recallLaunch, rememberLast, rememberLaunch, type Launch } from '../ui/launch'
import { menuButton } from './form'
import { createEditor } from './screens/editor'
import { createMenu } from './screens/menu'
import { createPlay } from './screens/play'
import type { Screen, ScreenOverlay } from './screens/screen'
import { createShowcase } from './screens/showcase'
import { createTerrainTest, isTerrainTest } from './screens/terrain'
import { createGui, type Ui } from './ui'
import { COLORS } from './widgets'

/** Как часто строится кадр интерфейса без ввода, в миллисекундах: панели берут состояние игры опросом. */
const FRAME_MS = 100
/** Доли общей работы загрузки: звук синтезируется примерно вдесятеро дольше, чем рисуется графика. */
const ART_SHARE = 0.08
const GPU_SHARE = 0.04
const SOUND_SHARE = 0.88
export interface AppOptions {
  /** С чего начать после загрузки: игра или редактор, минуя меню (нативная оболочка, адресная строка). */
  launch?: Launch
  /** Без экрана загрузки с кнопкой «Продолжить»: у окна нет запрета на звук до первого нажатия. */
  skipContinue?: boolean
}

/** Запускает приложение в элементе root: холст во всё окно и интерфейс на нём. */
export function startApp(root: HTMLElement, options: AppOptions = {}) {
  const canvas = stage()
  Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%', touchAction: 'none', userSelect: 'none', webkitTouchCallout: 'none' })
  root.appendChild(canvas)
  const gui = createGui(root, () => render(performance.now()))
  let screen: Screen | null = null
  let built = -Infinity
  let size = ''
  let rendering = false

  const overlay: ScreenOverlay = {
    covers: (x, y) => gui.covers(x, y),
    insets: (width, height) => screen?.insets ? screen.insets(width, height) : { top: 0, bottom: 0, right: 0 },
  }

  function render(now: number) {
    if (!screen || rendering) return
    const width = canvas.clientWidth || innerWidth
    const height = canvas.clientHeight || innerHeight
    const nextSize = `${width}x${height}`
    built = now
    size = nextSize
    const current = screen
    rendering = true
    try {
      gui.frame(width, height, (ui) => current.draw(ui))
    } finally {
      rendering = false
    }
  }

  const show = (next: Screen | null) => {
    screen?.destroy()
    screen = next
    built = -Infinity
  }

  // Экран загрузки: графика и звук готовятся в воркерах; готово — «Продолжить» (браузер не даёт звуку играть, пока
  // на странице ничего не нажали, а так и музыка меню, и игра звучат сразу).
  let share = 0
  let ready = false
  let assetError: string | null = null
  const loading: Screen = {
    draw(ui: Ui) {
      ui.box({ anchor: { left: 0, right: 0, top: 0, bottom: 0 }, background: '#08111c', direction: 'column', align: 'center', justify: 'center', gap: 16, padding: [0, 16] }, () => {
        ui.text('Kharos', { font: 'logo', color: COLORS.bright, shadow: COLORS.ink, lift: 2 })
        const width = Math.min(320, ui.width - 32)
        if (assetError !== null) {
          ui.text(t('game.assetFailed'), { color: COLORS.bad, wrap: width })
          ui.text(assetError, { color: COLORS.soft, wrap: width })
          if (menuButton(ui, 'loading:reload', t('game.reload'), { width: 160, height: 44 })) location.reload()
          return
        }
        ui.box({ skin: 'well', width, height: 24, padding: 4, direction: 'row' }, () => {
          // Заполнение — полосами по 8 пикселей, как индикаторы на зданиях.
          const fill = Math.floor((width - 8) * share)
          ui.box({ direction: 'row', gap: 2 }, () => {
            for (let x = 0; x < fill; x += 8) ui.box({ width: Math.min(6, fill - x), height: 16, background: COLORS.teamMid })
          })
        })
        if (ready) {
          if (menuButton(ui, 'loading:proceed', t('common.resume'), { primary: true, width: 160, height: 40 })) proceed()
        } else ui.box({ height: 40, direction: 'row', align: 'center' }, () => ui.text(t('game.loadingAssets', { percent: Math.floor(share * 100) }), { color: COLORS.soft, shadow: COLORS.ink }))
      })
    },
    destroy() {},
  }
  // Продолжить можно и с клавиатуры: Enter или пробел.
  const onLoadingKey = (event: KeyboardEvent) => {
    if (screen === loading && ready && !(event.target instanceof HTMLButtonElement) && (event.code === 'Enter' || event.code === 'Space')) proceed()
  }
  window.addEventListener('keydown', onLoadingKey)

  /** Главное меню над витриной. */
  const menu = (): Screen => {
    const showcase = createShowcase(DEFAULT_SETTINGS, overlay)
    const main = createMenu(open)
    return {
      get animate() {
        return showcase.animate
      },
      draw(ui) {
        showcase.draw(ui)
        main.draw(ui)
      },
      destroy() {
        main.destroy()
        showcase.destroy()
      },
    }
  }

  /** Открывает игру, редактор или — без запуска — меню. Перезагрузка страницы возвращает туда же. */
  function open(launch: Launch | null) {
    rememberLaunch(launch)
    if (launch) rememberLast(launch)
    const exit = () => {
      // Из игры, открытой адресной строкой, меню возвращает без параметров: иначе перезагрузка снова откроет её.
      if (typeof history !== 'undefined' && location.search) history.replaceState(null, '', location.pathname)
      open(null)
    }
    if (!launch) show(menu())
    else if (launch.kind === 'editor') show(createEditor(launch, DEFAULT_SETTINGS, overlay, exit))
    else show(createPlay(launch, DEFAULT_SETTINGS, gui, overlay, exit))
  }

  function proceed() {
    if (screen !== loading) return
    window.removeEventListener('keydown', onLoadingKey)
    markActivated()
    open(options.launch ?? launchFromAddress() ?? recallLaunch())
  }

  if (isTerrainTest()) show(createTerrainTest())
  else {
    show(loading)
    let art = 0
    let gpu = 0
    let sound = 0
    const progress = () => (share = art * ART_SHARE + gpu * GPU_SHARE + sound * SOUND_SHARE)
    void Promise.all([
      loadArt((value) => ((art = value), progress())).then((drawn) => warmUp(drawn, (value) => ((gpu = value), progress()))),
      loadSounds((value) => ((sound = value), progress())),
    ]).then(() => {
      // Доли — оценка: какая-то часть могла не дослать последнюю. Готово — значит полоса полная.
      share = 1
      ready = true
      if (options.skipContinue) proceed()
    }).catch((reason: unknown) => {
      assetError = reason instanceof Error ? reason.message : String(reason)
    })
  }

  // Клики отрисовывают DOM сразу, чтобы браузер сохранил разрешение открыть экранную клавиатуру.
  // Между событиями обновляем игровое состояние по таймеру или каждый кадр для движущихся элементов.
  const tick = (now: number) => {
    requestAnimationFrame(tick)
    const resized = size !== `${canvas.clientWidth}x${canvas.clientHeight}`
    if (resized || gui.touched || screen?.animate || now - built >= FRAME_MS || screen === loading) render(now)
  }
  render(performance.now())
  requestAnimationFrame(tick)
}
