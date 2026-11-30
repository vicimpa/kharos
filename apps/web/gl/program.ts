import { shared } from './shared'
import type { TextureView } from './texture'

export type UniformValue = number | ArrayLike<number> | TextureView
export type Uniforms = Record<string, UniformValue>

export interface Program {
  readonly handle: WebGLProgram
  /**
   * Делает программу текущей и задаёт юниформы. Наборов может быть несколько: общие для кадра и свои.
   * Имена, которых в шейдере нет, пропускаются — один набор годится для разных шейдеров.
   */
  use(...uniforms: Uniforms[]): void
}

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('Не удалось создать шейдер WebGL')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const kind = type === gl.VERTEX_SHADER ? 'вершинного' : 'фрагментного'
    const log = gl.getShaderInfoLog(shader)
    gl.deleteShader(shader)
    throw new Error(`Ошибка ${kind} шейдера:\n${log}`)
  }
  return shader
}

/**
 * Собирает программу из исходников GLSL ES 3.00. Юниформы находит сама: use({ uZoom: 32, uMap: texture }).
 * Текстуры раскладываются по текстурным блокам автоматически. Атрибут aCorner всегда получает место 0 —
 * это угол единичного квадрата, общий для всех шейдеров (см. quads.ts).
 * Программа с такими исходниками собирается на контекст один раз: сборка шейдера — самое долгое, что делает
 * видеокарта при запуске, и новой игре (а витрине меню — каждому слайду) повторять её незачем.
 */
export function createProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string): Program {
  return shared(gl, `program\n${vertex}\n${fragment}`, () => build(gl, vertex, fragment))
}

function build(gl: WebGL2RenderingContext, vertex: string, fragment: string): Program {
  const handle = gl.createProgram()
  if (!handle) throw new Error('Не удалось создать программу WebGL')
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = compile(gl, type, source)
      gl.attachShader(handle, shader)
      gl.deleteShader(shader)
    }
    gl.bindAttribLocation(handle, 0, 'aCorner')
    gl.linkProgram(handle)
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) {
      throw new Error(`Ошибка сборки шейдерной программы:\n${gl.getProgramInfoLog(handle)}`)
    }
    return uniformsOf(gl, handle)
  } catch (reason) {
    gl.deleteProgram(handle)
    throw reason
  }
}

function scalar(value: UniformValue, name: string) {
  if (typeof value !== 'number') throw new TypeError(`Юниформ ${name} ожидает число`)
  return value
}

function vector(value: UniformValue, name: string): Float32List {
  if (typeof value !== 'object' || !('length' in value)) throw new TypeError(`Юниформ ${name} ожидает вектор`)
  if (Array.isArray(value) || value instanceof Float32Array) return value
  return Array.from(value)
}

function uniformsOf(gl: WebGL2RenderingContext, handle: WebGLProgram): Program {
  const setters = new Map<string, (value: UniformValue) => void>()
  let units = 0
  const count = gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS) as number
  for (let i = 0; i < count; i++) {
    const info = gl.getActiveUniform(handle, i)!
    const location = gl.getUniformLocation(handle, info.name)
    // Массивы шейдер называет «uName[0]».
    const name = info.name.replace(/\[0\]$/, '')
    const isArray = info.size > 1
    switch (info.type) {
      case gl.FLOAT:
        setters.set(name, isArray ? (value) => gl.uniform1fv(location, vector(value, name)) : (value) => gl.uniform1f(location, scalar(value, name)))
        break
      case gl.FLOAT_VEC2:
        setters.set(name, (value) => gl.uniform2fv(location, vector(value, name)))
        break
      case gl.FLOAT_VEC3:
        setters.set(name, (value) => gl.uniform3fv(location, vector(value, name)))
        break
      case gl.FLOAT_VEC4:
        setters.set(name, (value) => gl.uniform4fv(location, vector(value, name)))
        break
      case gl.INT:
      case gl.BOOL:
        setters.set(name, (value) => gl.uniform1i(location, scalar(value, name)))
        break
      case gl.SAMPLER_2D: {
        const unit = units++
        setters.set(name, (texture) => {
          if (typeof texture !== 'object' || !('handle' in texture)) throw new TypeError(`Юниформ ${name} ожидает текстуру`)
          gl.activeTexture(gl.TEXTURE0 + unit)
          gl.bindTexture(gl.TEXTURE_2D, texture.handle)
          gl.uniform1i(location, unit)
        })
        break
      }
      default:
        throw new Error(`Юниформ ${name}: тип 0x${info.type.toString(16)} не поддерживается`)
    }
  }

  return {
    handle,
    use(...uniforms) {
      gl.useProgram(handle)
      for (const group of uniforms) {
        for (const name in group) setters.get(name)?.(group[name])
      }
    },
  }
}
