import { createProgram, createQuads } from '../../gl'

const VERTEX = `#version 300 es
in vec2 aCorner;
in vec4 aGate;
in vec3 aPhase;
uniform vec2 uScale;
uniform vec2 uOffset;
out vec2 vAt;
out vec3 vPhase;

void main() {
  vec2 axis = aGate.zw;
  vAt = (aCorner - 0.5) * vec2(6.0, 4.5);
  vPhase = aPhase;
  vec2 tile = aGate.xy + axis * vAt.x + vec2(-axis.y, axis.x) * vAt.y + uOffset;
  gl_Position = vec4(tile.x * uScale.x, -tile.y * uScale.y, 0.0, 1.0);
}
`

// Тёмная горловина перекрывает нос корабля при пересечении. Светящиеся дуги вращаются
// вокруг неё, а короткая продольная вспышка отмечает момент перехода.
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vAt;
in vec3 vPhase;
out vec4 finalColor;

void main() {
  float opening = vPhase.x;
  float flash = vPhase.y;
  float time = vPhase.z;
  vec2 p = (floor(vAt * 24.0) + 0.5) / 24.0;
  vec2 q = p / (vec2(0.65, 1.48) * max(0.025, opening));
  float r = length(q);
  float rim = abs(r - 1.0);
  float angle = atan(q.y, q.x);
  float spiral = max(0.0, cos(angle * 3.0 - 13.0 * r + time * 10.0));
  float arcs = 0.65 + 0.35 * cos(5.0 * angle - time * 17.0 + r * 9.0);
  float disk = 1.0 - smoothstep(0.97, 1.11, r);
  float halo = exp(-rim * 5.0);
  float edge = 1.0 - smoothstep(0.015, 0.085, rim);
  float streak = exp(-abs(p.y) * 9.0) * max(0.0, 1.0 - abs(p.x) / 2.9);
  vec3 core = mix(vec3(0.013, 0.025, 0.09), vec3(0.11, 0.10, 0.46), min(1.0, r * r));
  vec3 color = disk * core;
  color += vec3(0.14, 0.38, 1.0) * (halo + disk * spiral * spiral * r * 0.85);
  color += vec3(0.45, 0.94, 1.0) * (edge + arcs * halo * 0.75);
  color += vec3(0.25, 0.66, 1.0) * flash * (disk * 0.65 + streak * 2.3);
  finalColor = vec4(color, max(disk, halo * 0.62)) * smoothstep(0.0, 0.25, opening);
}
`

/** Одна ориентированная плоскость на открытый переход. */
export function createWormholes(gl: WebGL2RenderingContext) {
  const program = createProgram(gl, VERTEX, FRAGMENT)
  return { program, gates: createQuads(gl, program, { aGate: 4, aPhase: 3 }) }
}
