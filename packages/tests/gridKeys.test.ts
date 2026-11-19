import { expect, test } from 'bun:test'
import { bindGridKey, DEFAULT_GRID_KEYS, prefs, setPrefs } from '@kharos/client/game/prefs'

test('ячейка принимает свободную клавишу, меняет занятую и сохраняет резерв для остальных команд', () => {
  const saved = prefs()
  try {
    setPrefs({ ...saved, gridKeys: DEFAULT_GRID_KEYS })
    bindGridKey(0, 'KeyQ')
    expect(prefs().gridKeys[0]).toBe('KeyQ')
    expect(prefs().gridKeys).not.toContain('KeyT')
    bindGridKey(0, 'KeyY')
    expect(prefs().gridKeys.slice(0, 2)).toEqual(['KeyY', 'KeyQ'])
    for (const code of ['KeyW', 'KeyR', 'KeyP', 'KeyX', 'Digit1', 'Escape']) bindGridKey(0, code)
    bindGridKey(-1, 'KeyC')
    expect(prefs().gridKeys[0]).toBe('KeyY')
    expect(new Set(prefs().gridKeys).size).toBe(12)
  } finally { setPrefs(saved) }
})
