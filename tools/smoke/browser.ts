/**
 * Снимает страницу в headless Chrome после нажатия Enter. Ошибки консоли и страницы дают код выхода 1.
 * bun tools/smoke/browser.ts <url> <файл снимка> [секунд до Enter] [секунд после]
 * CHROME задаёт путь к браузеру. SMOKE_NO_WORKERS проверяет запуск без Worker и SharedWorker.
 */
import { chromium } from 'playwright-core'

const [url, shot, loadSeconds = '6', playSeconds = '4'] = process.argv.slice(2)
if (!url || !shot) throw new Error('bun tools/smoke/browser.ts <url> <файл снимка> [секунд до Enter] [секунд после]')

const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  args: ['--enable-unsafe-swiftshader'],
})
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text())
  })
  if (process.env.SMOKE_NO_WORKERS) await page.addInitScript(() => {
    Reflect.deleteProperty(globalThis, 'SharedWorker')
    Reflect.deleteProperty(globalThis, 'Worker')
  })
  await page.goto(url, { waitUntil: 'commit' })
  await Bun.sleep(Number(loadSeconds) * 1000)
  await page.keyboard.press('Enter')
  await Bun.sleep(Number(playSeconds) * 1000)
  await page.screenshot({ path: shot, type: 'png' })
  if (errors.length) throw new Error(errors.join('\n'))
  console.log(`Ошибок нет, снимок записан в ${shot}`)
} finally {
  await browser.close()
}
