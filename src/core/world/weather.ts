import type { Weather, Settings } from '../../shared/model'

const paths: Record<Weather, [Weather, Weather, number]> = {
  sunny: ['cloudy', 'night_clear', 0.65],
  cloudy: ['rainy', 'sunny', 0.55],
  rainy: ['cloudy', 'sunny', 0.75],
  night_clear: ['sunny', 'cloudy', 0.8],
}
export class WeatherClock {
  weatherMode: Settings['weatherMode'] = 'auto'
  weatherMinutes = 4
  remaining = 4800
  reset(
    { weatherMinutes, weatherMode }: Pick<Settings, 'weatherMinutes' | 'weatherMode'> = this,
    remaining = weatherMinutes * 1200,
  ) {
    this.weatherMode = weatherMode
    this.weatherMinutes = weatherMinutes
    this.remaining = remaining
  }
  tick(weather: Weather) {
    if (this.weatherMode === 'manual' || --this.remaining > 0) return
    this.reset()
    const [first, second, chance] = paths[weather]
    return Math.random() < chance ? first : second
  }
  view() {
    return {
      weatherMinutes: this.weatherMinutes,
      weatherMode: this.weatherMode,
      secondsLeft: Math.ceil(this.remaining / 20),
    }
  }
}
