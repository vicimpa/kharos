import { bindScreen, createProgram, createQuads, createTarget, type Quads, setBlend } from '../../gl'
import type { Scene } from '../../game/scene'
import { graphics } from '../graphics'
import type { Frame, Pass } from '../renderer'
import { TEXELS_PER_TILE, blitTexelGrid, createBlitProgram, createTexelGrid, fitTexelGrid } from '../texelGrid'

/** Цвет, которым огни освещают землю, и цвет их ореола. */
const LIGHT_COLOR = [0xa8 / 255, 0xd0 / 255, 0xff / 255]
const BLOOM_COLOR = [0x5a / 255, 0xa9 / 255, 0xff / 255]
/** Яркость ореолов огней днём; к ночи растёт до 1. */
const DAY_BLOOM = 0.35
/** Сколько раз луч проверяется на преграду на каждом уровне теней. */
const SHADOW_STEPS = [10, 20, 40]
/** Огни слабее этого не рисуются. */
const MIN_LEVEL = 0.02

// Оттенки освещения: ночь, сумерки (добавка в середине шкалы) и полдень — белый, то есть без изменений.
const NIGHT = [0.16, 0.2, 0.42]
const DUSK = [0.1, 0.0, -0.1]

/** Цвет, на который умножается картинка при данном уровне освещения. */
function lightTint(light: number) {
  const dusk = 1 - Math.abs(light * 2 - 1)
  return NIGHT.map((night, i) => Math.min(1, Math.max(0, night + (1 - night) * light + DUSK[i] * dusk)))
}

// Пятно света: квадрат в пикселях местности, яркость спадает от центра к краю ступенями с дизерингом,
// как пелена погоды. Сетка пятна совпадает с сеткой пиксель-арта, если центр огня стоит на её узле.
const SPOT_VERTEX = `#version 300 es
in vec2 aCorner;
in vec4 aSpot; // x, y центра в тайлах от камеры; радиус в пикселях местности; яркость
uniform vec2 uScale;
uniform vec2 uOffset;
out vec2 vTexel;
flat out float vRadius;
flat out float vLevel;

const float TEXELS_PER_TILE = float(${TEXELS_PER_TILE});

void main() {
  vRadius = aSpot.z;
  vLevel = aSpot.w;
  vTexel = aCorner * vRadius * 2.0;
  vec2 tile = aSpot.xy + (vTexel - vRadius) / TEXELS_PER_TILE + uOffset;
  gl_Position = vec4(tile.x * uScale.x, -tile.y * uScale.y, 0.0, 1.0);
}
`

const SPOT_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vTexel;
flat in float vRadius;
flat in float vLevel;
uniform vec3 uColor;
uniform float uStrength;
out vec4 finalColor;

// Ступеней яркости в пятне.
const float LEVELS = 5.0;
const float BAYER[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);

void main() {
  ivec2 texel = ivec2(floor(vTexel));
  float falloff = length(vec2(texel) + 0.5 - vRadius) / vRadius;
  float value = pow(max(0.0, 1.0 - falloff), 2.0);
  float dither = (BAYER[(texel.y & 3) * 4 + (texel.x & 3)] + 0.5) / 16.0;
  float stepped = min(1.0, floor(value * LEVELS + dither) / LEVELS);

  // Издалека пиксели пятна мельче пикселя экрана: дизеринг там дал бы рябь, поэтому переходим к плавному спаду.
  float texelPixels = 1.0 / max(fwidth(vTexel.x), 0.0001);
  float detail = clamp(texelPixels * 2.0 - 1.0, 0.0, 1.0);
  float alpha = mix(value, stepped, detail) * vLevel * uStrength;
  finalColor = vec4(uColor * alpha, alpha);
}
`

// Луч: квадрат вокруг источника, в котором светится только конус по направлению луча. Тень считается
// на каждый пиксель местности: от него к источнику идём по карте силуэтов и смотрим, нет ли преграды.
const BEAM_LAYOUT = { aBeam: 4, aCone: 4, aAltitude: 1 }
const BEAM_VERTEX = `#version 300 es
in vec2 aCorner;
in vec4 aBeam; // x, y источника в тайлах от камеры; длина в пикселях местности; яркость
in vec4 aCone; // направление (cos, sin); полуширина у источника; расширение на пиксель длины
in float aAltitude;
uniform vec2 uScale;
uniform vec2 uOffset;
out vec2 vTexel;
flat out vec4 vBeam;
flat out vec4 vCone;
flat out float vAltitude;

const float TEXELS_PER_TILE = float(${TEXELS_PER_TILE});

void main() {
  vBeam = aBeam;
  vCone = aCone;
  vAltitude = aAltitude;
  vTexel = (aCorner * 2.0 - 1.0) * aBeam.z;
  vec2 tile = aBeam.xy + vTexel / TEXELS_PER_TILE + uOffset;
  gl_Position = vec4(tile.x * uScale.x, -tile.y * uScale.y, 0.0, 1.0);
}
`

/**
 * Шейдер луча на заданное число проверок тени. Число вшито константой, а не приходит юниформом: в Chrome на Windows
 * шейдер переводится в HLSL, и цикл с границей, не известной при сборке, его компилятор разворачивает вслепую —
 * сборка занимает десятки секунд и держит процесс видеокарты, общий на весь браузер. По той же причине выборка
 * в цикле — textureLod: ей не нужны производные, из-за которых цикл нельзя оставить циклом.
 */
const beamFragment = (steps: number) => `#version 300 es
precision highp float;
in vec2 vTexel;
flat in vec4 vBeam;
flat in vec4 vCone;
flat in float vAltitude;
uniform vec2 uScale;
uniform vec2 uOffset;
uniform vec3 uColor;
uniform sampler2D uOccluders;
out vec4 finalColor;

const float TEXELS_PER_TILE = float(${TEXELS_PER_TILE});
const float LEVELS = 5.0;
const float BAYER[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
// Сколько раз луч зрения проверяется на преграду (настройка графики: 10, 20 или 40) и на сколько пикселей
// от источника проверка не доходит: источник стоит у самого края своего юнита, и тот не должен затенять собственный свет.
const int STEPS = ${steps};
const float SKIP = 1.5;

float visibility(vec2 texel, vec2 direction) {
  // В полёте не читаем силуэты земли. При снижении тень за препятствием постепенно темнеет.
  if (vAltitude >= 1.0) return 1.0;
  // От пикселя к источнику. Преграда, внутри которой лежит сам пиксель, не в счёт: луч освещает то, во что упёрся.
  vec2 from = vBeam.xy + uOffset + texel / TEXELS_PER_TILE;
  vec2 to = vBeam.xy + uOffset + direction * SKIP / TEXELS_PER_TILE;
  bool outside = false;
  for (int i = 0; i < STEPS; i++) {
    vec2 tile = mix(from, to, (float(i) + 0.5) / float(STEPS));
    vec2 uv = vec2(tile.x * uScale.x, -tile.y * uScale.y) * 0.5 + 0.5;
    bool solid = textureLod(uOccluders, uv, 0.0).a > 0.5;
    if (!solid) outside = true;
    else if (outside) return vAltitude;
  }
  return 1.0;
}

void main() {
  ivec2 cell = ivec2(floor(vTexel));
  vec2 texel = vec2(cell) + 0.5;
  vec2 direction = vCone.xy;
  float along = dot(texel, direction);
  float across = abs(dot(texel, vec2(-direction.y, direction.x)));
  float side = across / (vCone.z + max(along, 0.0) * vCone.w);
  float value = pow(max(0.0, 1.0 - length(texel) / vBeam.z), 1.5) * max(0.0, 1.0 - side * side);
  if (along <= 0.0 || value <= 0.0) discard;

  float dither = (BAYER[(cell.y & 3) * 4 + (cell.x & 3)] + 0.5) / 16.0;
  float stepped = min(1.0, floor(value * LEVELS + dither) / LEVELS);
  float texelPixels = 1.0 / max(fwidth(vTexel.x), 0.0001);
  float detail = clamp(texelPixels * 2.0 - 1.0, 0.0, 1.0);
  float alpha = mix(value, stepped, detail) * vBeam.w * visibility(texel, direction);
  finalColor = vec4(uColor * alpha, alpha);
}
`

/** Переносит лучи в координаты камеры. Карта силуэтов нужна, только если есть луч ниже высоты полёта. */
export function projectBeams({ camera, lights }: Frame, beams: Pick<Quads, 'push'>) {
  const rays = lights.beams
  let needsOccluders = false
  for (let i = 0; i < rays.length; i += 9) {
    const altitude = rays[i + 8]
    if (altitude < 1) needsOccluders = true
    beams.push(rays[i] - camera.x, rays[i + 1] - camera.y, rays[i + 2], rays[i + 3], rays[i + 4], rays[i + 5], rays[i + 6], rays[i + 7], altitude)
  }
  return needsOccluders
}

/**
 * Проход освещения. Затемнение — умножение картинки на карту освещённости: цвет времени суток плюс пятна
 * от огней, которые возвращают земле её дневной цвет. Поверх — ореолы самих огней.
 * Огни берёт из frame.lights, поэтому ставится после всех проходов, которые их добавляют.
 * casters — проходы, чьи силуэты (drawOccluders) отбрасывают тень от лучей.
 */
export function createLightingPass(gl: WebGL2RenderingContext, scene: Scene, casters: Pass[] = []): Pass {
  const spotProgram = createProgram(gl, SPOT_VERTEX, SPOT_FRAGMENT)
  const blitProgram = createBlitProgram(gl)
  // Программа луча собрана под текущую точность теней; сменили настройку — собирается заново вместе с квадратами.
  let steps = SHADOW_STEPS[graphics().shadows]
  let beamProgram = createProgram(gl, BEAM_VERTEX, beamFragment(steps))
  const cut = createQuads(gl, spotProgram, { aSpot: 4 })
  const bloom = createQuads(gl, spotProgram, { aSpot: 4 })
  const lightmap = createTarget(gl)
  let beams = createQuads(gl, beamProgram, BEAM_LAYOUT)
  const occluders = createTarget(gl)
  /** Карты освещённости и силуэтов: у них свой размер и свой сдвиг. */
  const grid = createTexelGrid()

  return {
    draw(frame) {
      const { camera, view, lights } = frame
      const { light } = scene.weather

      cut.clear()
      bloom.clear()
      const { data } = lights
      for (let i = 0; i < data.length; i += 5) {
        const level = data[i + 4]
        if (level <= MIN_LEVEL) continue
        const x = data[i] - camera.x
        const y = data[i + 1] - camera.y
        // Нулевой радиус — огонь без пятна или без ореола.
        if (data[i + 2] > 0) cut.push(x, y, data[i + 2], level)
        if (data[i + 3] > 0) bloom.push(x, y, data[i + 3], level)
      }

      if (steps !== SHADOW_STEPS[graphics().shadows]) {
        beams.destroy()
        steps = SHADOW_STEPS[graphics().shadows]
        beamProgram = createProgram(gl, BEAM_VERTEX, beamFragment(steps))
        beams = createQuads(gl, beamProgram, BEAM_LAYOUT)
      }
      beams.clear()
      const needsOccluders = projectBeams(frame, beams)

      // Свет одинаков в пределах пикселя местности, поэтому карты освещённости и силуэтов рисуются в сетке местности.
      fitTexelGrid(grid, frame)
      const { view: mapView, width: mapWidth, height: mapHeight } = grid

      if (light < 1 && needsOccluders) {
        // Карта силуэтов: по ней лучи узнают, что им загораживает землю.
        occluders.bind(mapWidth, mapHeight)
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
        for (const caster of casters) caster.drawOccluders?.(mapView)
      }

      setBlend(gl, 'add')
      if (light < 1) {
        // Карта освещённости рисуется заново каждый кадр.
        const [red, green, blue] = lightTint(light)
        lightmap.bind(mapWidth, mapHeight)
        gl.clearColor(red, green, blue, 1)
        gl.clear(gl.COLOR_BUFFER_BIT)
        spotProgram.use(mapView, { uColor: LIGHT_COLOR, uStrength: 1 })
        cut.draw()
        if (beams.count) {
          beamProgram.use(mapView, { uColor: LIGHT_COLOR, uOccluders: occluders.texture })
          beams.draw()
        }

        bindScreen(gl)
        setBlend(gl, 'multiply')
        blitTexelGrid(gl, blitProgram, grid, frame, lightmap.texture)
        setBlend(gl, 'add')
      }

      spotProgram.use(view, { uColor: BLOOM_COLOR, uStrength: DAY_BLOOM + (1 - DAY_BLOOM) * (1 - light) })
      bloom.draw()
    },
    destroy() {
      cut.destroy()
      bloom.destroy()
      lightmap.destroy()
      beams.destroy()
      occluders.destroy()
    },
  }
}
