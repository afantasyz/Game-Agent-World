import { catches } from '../../assets/pond'
import { BITE_WINDOW, type Weather } from '../../shared/model'
import type { MiniGameDefinition } from './index'

// Percentages, not relative weights: seasonal visitors take their share from common carp.
export function odds(weather: Weather) {
  const weights: Record<string, number> = {
    koi_tancho: 12,
    koi_gold: weather === 'sunny' ? 16 : 8,
    loach_rain: weather === 'rainy' ? 18 : 0,
    koi_starlight: weather === 'night_clear' ? 6 : 0,
    crab_tiny: ['cloudy', 'rainy'].includes(weather) ? 12 : 0,
    bottle_note: 6,
    boot_moss: 10,
  }
  weights.carp_common = 100 - Object.values(weights).reduce((a, b) => a + b, 0)
  return weights
}
function draw(weather: Weather) {
  const weights = odds(weather)
  let roll = Math.random() * 100
  return catches.find((item) => (roll -= weights[item.id]) < 0)!
}
export const pond: MiniGameDefinition = {
  id: 'pond_fishing',
  name: '庭院锦鲤钓鱼',
  description: '看准浮漂下沉的时机提竿，收集随天气变化的池塘奇遇。',
  mapId: 'courtyard',
  objectId: 'obj_yard_pond',
  action: 'fish',
  items: catches,
  cooldownMs: 15000,
  present({ progress, ...outcome }) {
    const { item, first_discovery } = outcome
    const summary = item ? '钓到了' + item.name + (first_discovery ? '，点亮了家园图鉴' : '') : undefined
    return {
      summary,
      bubble: summary ? summary + '！' : '鱼儿溜走啦～',
      result: {
        ...outcome,
        pond_collection_progress: progress,
        ...(!item ? { notice: '鱼儿轻轻吐掉鱼饵游走了，再试一次吧' } : {}),
      },
    }
  },
  startUser(tick) {
    const bite = tick + 30 + Math.floor(Math.random() * 41)
    return { activeAt: bite, expires: bite + BITE_WINDOW }
  },
  finishUser(round, tick, weather) {
    return tick >= round.activeAt && tick < round.expires ? draw(weather) : null
  },
  playAgent(weather) {
    return Math.random() < 0.85 ? draw(weather) : null
  },
}
