import { JET_BACK, JET_SIDE, shuttleOrders, shuttlePose } from '../../game/shuttle'
import type { Scene } from '../../game/scene'
import { setBlend, type Quads } from '../../gl'
import type { AtlasFrame } from '../art/atlas'
import { createLineProgram, createLines } from '../lines'
import type { Frame, View } from '../renderer'
import { createWormholes } from './wormhole'

export function shuttlePass(gl: WebGL2RenderingContext, scene: Scene, sprite: (angle: number) => AtlasFrame, hulls: Quads, shadows: Quads) {
  const program = createLineProgram(gl)
  const light = createLines(gl, program)

  const { program: portal, gates } = createWormholes(gl)

  return {
    collect({ camera, lights, width: screenX, height: screenY }: Frame) {
      light.clear()
      gates.clear()
      const { world, time } = scene.sim
      for (const [id, order, at] of shuttleOrders(world)) {
        const pose = shuttlePose(id, at, order, time)
        if (!pose) continue
        const { opening, flash, lift, alpha, thrust, facing, loading } = pose
        const x = pose.x - camera.x, y = pose.y - camera.y
        if (Math.abs(x) > screenX / camera.zoom / 2 + 6 || Math.abs(y) > screenY / camera.zoom / 2 + 6) continue
        if (opening > 0) {
          gates.push(pose.gateX - camera.x, pose.gateY - camera.y, Math.cos(pose.course), Math.sin(pose.course), opening, flash, pose.seconds)
          lights.add(pose.gateX, pose.gateY, 42, 22, opening * 0.45 + flash * 0.65)
        }
        if (alpha <= 0) continue
        const { u, v, width, height } = sprite(facing)
        const size = pose.size
        const shift = 0.08 + lift * 0.5
        shadows.push(x - 1 + shift, y - 1 + shift + pose.height, 2, 2, u, v, width, height, 0, 0, 0, (0.46 - lift * 0.25) * alpha, 0)
        hulls.push(x - size / 2, y - size / 2, size, size, u, v, width, height, alpha, alpha, alpha, alpha, 0)
        if (thrust > 0) {
          const dx = Math.cos(facing), dy = Math.sin(facing)
          const jet = 0.09 + thrust ** 2 * (pose.inbound ? 0.36 : 1.1)
          const a = alpha * thrust
          for (const side of [-JET_SIDE, JET_SIDE]) {
            const ex = x - (JET_BACK * dx + side * dy) * size
            const ey = y - (JET_BACK * dy - side * dx) * size
            light.push(ex, ey, ex - dx * jet, ey - dy * jet, 0.22, 0.08 * a, 0.5 * a, a, a)
            light.push(ex, ey, ex - dx * jet / 2, ey - dy * jet / 2, 0.1, a, a, a, a)
          }
          lights.add(pose.x, pose.y, 42, 22, a * 0.4)
        }
        // Три замка на крышке трюма загораются по очереди перед взлётом.
        if (loading > 0) {
          for (let i = 0; i < 3; i++) {
            const a = Math.min(1, Math.max(0, loading * 5 - i - 1)) * Math.min(1, (1 - loading) * 8)
            const py = y + (8 - i * 3) / 16
            light.push(x - 0.13, py, x + 0.13, py, 0.12, a, 0.62 * a, 0.14 * a, a)
          }
        }
      }
    },
    visible: () => gates.count > 0 || light.count > 0,
    glow(view: View) {
      if (gates.count) {
        setBlend(gl, 'alpha')
        portal.use(view)
        gates.draw()
      }
      if (!light.count) return
      setBlend(gl, 'add')
      program.use(view)
      light.draw()
    },
    destroy() {
      light.destroy()
      gates.destroy()
    },
  }
}
