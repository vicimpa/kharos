import { rowKernel } from '@kharos/engine/ecs'
import { mounts } from './combat/mount'

/** В вычислитель импортируем только правила над снимком, без мира и его служб. */
export const runJob = rowKernel(mounts).receive
