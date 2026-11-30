/** Ведро жетонов: пропускает в среднем rate раз в секунду, а разом — не больше burst. now — часы в мс. */
export function createBucket(rate: number, burst: number, now: () => number = Date.now) {
  let tokens = burst
  let last = now()
  return {
    /** Берёт жетон; false — жетонов нет, действие пропускать нельзя. */
    take() {
      const time = now()
      tokens = Math.min(burst, tokens + ((time - last) / 1000) * rate)
      last = time
      if (tokens < 1) return false
      tokens--
      return true
    },
  }
}
