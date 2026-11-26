/** Число текселей на тайл в спрайтах, слоях карты и освещении. */
export const TEXELS_PER_TILE = 16

/** Координата в тайлах на ближайшем узле тексельной сетки. */
export const snapToTexel = (tile: number) => Math.round(tile * TEXELS_PER_TILE) / TEXELS_PER_TILE
