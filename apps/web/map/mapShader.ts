import { Biome, CLIFF_BIT, DUNE_SHIFT, Dunes, PEAK_RADIUS_LIMIT, PEAK_RADIUS_SCALE, STEP_BIT, Terrain } from '@kharos/engine/terrain'
import { TEXELS_PER_TILE } from '../render/texelGrid'
import { WINDOW } from './landWindow'

/** Формат текстуры карты одинаков у проходов земли и осадков. Константы встраиваются при компиляции GLSL. */
export const MAP_FRAGMENT_HEADER = `#version 300 es
precision highp float;
const int WINDOW = ${WINDOW};
const float PERIOD = float(WINDOW);
const float TEXELS_PER_TILE = float(${TEXELS_PER_TILE});
const int SWAMP = ${Terrain.Swamp}, SAND = ${Terrain.Sand}, ROCK = ${Terrain.Rock}, MOUNTAIN = ${Terrain.Mountain};
const int ERG = ${Biome.Erg}, SALT_FLATS = ${Biome.SaltFlats}, RED_WASTES = ${Biome.RedWastes}, MARSH = ${Biome.Marsh};
const int DUNE_SHIFT = ${DUNE_SHIFT}, DUNE_NONE = ${Dunes.None}, DUNE_MANY = ${Dunes.Many};
const int CLIFF_BIT = ${CLIFF_BIT}, STEP_BIT = ${STEP_BIT};
const float PEAK_RADIUS_SCALE = float(${PEAK_RADIUS_SCALE});
const int PEAK_SEARCH = ${Math.ceil(PEAK_RADIUS_LIMIT)};
`
