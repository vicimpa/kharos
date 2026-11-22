interface RewardSpec { credits: number; about?: string }

export const rewards = {
  deploy: { about: 'Развернул MCV в главное здание.', credits: 250 },
  unit: { about: 'Произвёл первый юнит.', credits: 50 },
  generator: { credits: 150 },
  matter: { credits: 200 },
  mine: { credits: 200 },
  metalYard: { credits: 50 },
  sale: { about: 'Первая продажа на космопорте: корабль улетел с товаром.', credits: 100 },
} as const satisfies Record<string, RewardSpec>
