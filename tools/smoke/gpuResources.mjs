// Проверяет владение настоящими объектами WebGL в headless Chromium. Запуск из корня под Bun.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { build } from 'vite'

const entry = 'kharos-gpu-check'
const [bundle] = await build({
  configFile: false, logLevel: 'error',
  plugins: [{
    name: entry,
    resolveId: id => id === entry || id.endsWith('/' + entry) ? '\0' + entry : null,
    load: id => id === '\0' + entry ? [
      "export { createProgram } from '@kharos/web/gl/program'",
      "export { drawOffscreen } from '@kharos/web/gl/texture'",
      "export { uploadAtlas, uploadAtlasSlowly } from '@kharos/web/render/art/atlas'",
      "export { stage } from '@kharos/web/render/stage'",
      "export { createScene } from '@kharos/web/game/scene'",
      "export { stagePasses } from '@kharos/web/render/passes'",
      "export { artAtlases, drawArt } from '@kharos/web/render/art/draw'",
      "export { createRenderer } from '@kharos/web/render/renderer'",
      "export { createLightingPass } from '@kharos/web/render/weather/lighting'",
      "export { createSim } from '@kharos/sim'",
      "export { DEFAULT_SETTINGS } from '@kharos/web/settings'",
    ].join('\n') : null,
  }],
  build: { write: false, lib: { entry, name: 'probe', formats: ['iife'] } },
})
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--enable-unsafe-swiftshader'] })
try {
  const page = await browser.newPage()
  await page.addScriptTag({ content: bundle.output.find(file => file.type === 'chunk' && file.isEntry).code })
  const recovered = await page.evaluate(async () => {
    const canvas = probe.stage()
    const gl = canvas.getContext('webgl2')
    const extension = gl?.getExtension('WEBGL_lose_context')
    if (!extension) throw new Error('В проверке нужно расширение WEBGL_lose_context')
    const atlas = { width: 4, height: 4, data: new Uint8Array(64), frames: [] }
    const partial = probe.uploadAtlasSlowly(gl, atlas)
    partial.next()
    const event = type => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(type)), 5000)
      canvas.addEventListener(type, () => { clearTimeout(timer); resolve() }, { once: true })
    })
    const lost = event('webglcontextlost')
    extension.loseContext()
    await lost
    const restored = event('webglcontextrestored')
    setTimeout(() => extension.restoreContext(), 0)
    await restored
    let interrupted = false
    try { partial.next() } catch (reason) { interrupted = reason.message.includes('Контекст WebGL потерян') }
    const retry = probe.uploadAtlas(gl, atlas)
    return { interrupted, valid: gl.isTexture(retry.texture.handle) }
  })
  assert.deepEqual(recovered, { interrupted: true, valid: true }, 'после восстановления доступна текстура нового контекста')
  const failedTarget = await page.evaluate(async () => {
    const gl = probe.stage().getContext('webgl2')
    let texture
    const make = gl.createTexture.bind(gl)
    gl.createTexture = () => (texture = make())
    gl.createFramebuffer = () => null
    let entered = false
    let failed = false
    try { await probe.drawOffscreen(gl, async () => { entered = true }) } catch (reason) { failed = reason.message.includes('цель') }
    return { entered, failed, released: !gl.isTexture(texture) }
  })
  assert.deepEqual(failedTarget, { entered: false, failed: true, released: true }, 'отказ в создании framebuffer освобождает его текстуру до начала кадра')
  const results = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2')
    if (!gl) throw new Error('В проверке нужен WebGL2')
    const atlas = { width: 4, height: 4, data: new Uint8Array(64), frames: [] }
    const partial = probe.uploadAtlasSlowly(gl, atlas)
    partial.next()
    const firstTexture = gl.getParameter(gl.TEXTURE_BINDING_2D)
    partial.return()
    const cancelled = !gl.isTexture(firstTexture)

    const partialAgain = probe.uploadAtlasSlowly(gl, atlas)
    partialAgain.next()
    const duplicate = gl.getParameter(gl.TEXTURE_BINDING_2D)
    const published = probe.uploadAtlas(gl, atlas)
    const completed = partialAgain.next()
    const shared = completed.done && completed.value === published && gl.isTexture(published.texture.handle) && !gl.isTexture(duplicate)

    const vertex = '#version 300 es\nvoid main(){gl_Position=vec4(0.,0.,0.,1.);}'
    const fragment = '#version 300 es\nprecision highp float; uniform float uScale; uniform vec2 uPoint; uniform sampler2D uMap; out vec4 c; void main(){c=texture(uMap,uPoint)*uScale;}'
    const program = probe.createProgram(gl, vertex, fragment)
    program.use({ uScale: 3, uPoint: new Float32Array([1, 2]), uMap: published.texture })
    const scale = gl.getUniform(program.handle, gl.getUniformLocation(program.handle, 'uScale'))
    const point = Array.from(gl.getUniform(program.handle, gl.getUniformLocation(program.handle, 'uPoint')))
    const errors = []
    for (const [name, value] of [['uScale', [1]], ['uPoint', 1], ['uMap', 1]]) {
      try { program.use({ [name]: value }) } catch (reason) { errors.push(reason instanceof TypeError && reason.message.includes(name)) }
    }
    const created = []
    const make = gl.createTexture.bind(gl)
    gl.createTexture = () => {
      const texture = make()
      created.push(texture)
      return texture
    }
    const sim = probe.createSim({ size: 96, generator: probe.DEFAULT_SETTINGS.generator })
    const scene = probe.createScene(sim, 1, probe.DEFAULT_SETTINGS)
    const art = probe.drawArt()
    const passes = probe.stagePasses(gl, scene, art, false)
    passes.next()
    const allocated = created.length
    passes.return()
    const released = created.every(texture => !gl.isTexture(texture))

    // Видеодрайвер отказал проходу освещения в последнем шейдере. Временная карта света не должна остаться.
    const source = gl.shaderSource.bind(gl)
    gl.shaderSource = (shader, text) => source(shader, text.includes('uniform sampler2D uOccluders;') ? 'bad shader' : text)
    let failed = false
    try { probe.createLightingPass(gl, scene) } catch (reason) { failed = reason.message.includes('шейдера') }
    gl.shaderSource = source
    const failedReleased = created.every(texture => !gl.isTexture(texture))

    for (const packed of probe.artAtlases(art)) probe.uploadAtlas(gl, packed)
    const firstWorking = created.length
    const staging = probe.stagePasses(gl, scene, art, false)
    let step = staging.next()
    while (!step.done) step = staging.next()
    const built = step.value
    const renderer = probe.createRenderer(gl.canvas, () => built.passes)
    const { width, height } = renderer.resize()
    built.landWindow.update(sim.land, scene.camera, width, height)
    renderer.draw(scene.camera, 0, 0)
    renderer.destroy()
    built.landWindow.destroy()
    const working = created.slice(firstWorking)
    sim.destroy()
    return { cancelled, shared, scale, point, errors, allocated, released, failed, failedReleased, working: working.length, workingReleased: working.every(texture => !gl.isTexture(texture)), error: gl.getError() }
  })
  assert.equal(results.cancelled, true, 'прерывание освобождает частичный атлас')
  assert.equal(results.shared, true, 'при гонке остаётся единственная опубликованная текстура')
  assert.equal(results.scale, 3)
  assert.deepEqual(results.point, [1, 2])
  assert.deepEqual(results.errors, [true, true, true])
  assert.ok(results.allocated > 0)
  assert.equal(results.released, true, 'прерывание освобождает карту и ресурсы готовых проходов')
  assert.equal(results.failed, true)
  assert.equal(results.failedReleased, true, 'ошибка сборки шейдера освобождает текущий проход')
  assert.ok(results.working > 0)
  assert.equal(results.workingReleased, true, 'закрытие после полного кадра освобождает все рабочие текстуры')
  assert.equal(results.error, 0)
  console.log(`OK: восстановление контекста, атласы, шейдеры, отмена подготовки и освобождение рабочих текстур (${results.working})`)
} finally {
  await browser.close()
}
