/** Сторона новой карты в тайлах. */
export const DEFAULT_WORLD_SIZE = 1024

/**
 * Параметры случайного боя. Действуют со следующего боя: идущий не прерывают.
 * Поля с именами юнитов — насколько часто тип попадает в армию: 0 — не попадает совсем.
 */
export const DEFAULT_BATTLE_CONFIG = {
  /** Сколько кредитов стоит армия каждой стороны. */
  budget: 3500,
  /** На сколько тайлов от точки встречи стоит передний ряд каждой стороны. */
  gap: 6,
  /** 1 — у сторон одинаковый состав, 0 — у каждой свой. */
  mirror: 0,
  infantry: 1,
  rocketeer: 1,
  buggy: 1,
  lancer: 1,
  tank: 1,
  tesla: 1,
  carrier: 1,
  drone: 1,
  gunship: 1,
}
export type BattleConfig = typeof DEFAULT_BATTLE_CONFIG
