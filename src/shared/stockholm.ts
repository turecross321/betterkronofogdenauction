const zone = 'Europe/Stockholm'
const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
const hourFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' })
const clockFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export const stockholmDay = (at: number) => dayFormat.format(at)
export const stockholmHour = (at: number) => Number(hourFormat.format(at))

export function stockholmTime(year: number, month: number, day: number, time: string): number | null {
  const [hours, minutes] = time.split(':').map(Number)
  const utc = Date.UTC(year, month - 1, day, hours, minutes)
  const wallTime = new Date(utc)
  if (wallTime.getUTCFullYear() !== year || wallTime.getUTCMonth() !== month - 1 || wallTime.getUTCDate() !== day) return null
  const date = wallTime.toISOString().slice(0, 10)
  const matches = [1, 2].map(offset => utc - offset * 3_600_000)
    .filter(at => stockholmDay(at) === date && clockFormat.format(at) === time)
  // During the autumn clock change some times occur twice.
  return matches.length === 1 ? matches[0] : null
}
