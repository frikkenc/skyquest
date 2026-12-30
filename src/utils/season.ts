import { EVENT_INSTANCES } from '../data/mockData'

/** The season the home page and schedule lead with. Bump when next year's events are added. */
export const CURRENT_SEASON = 2027

/** Every season with events on the site, newest first. */
export const SEASONS: number[] = [...new Set(EVENT_INSTANCES.map(e => seasonOfDate(e.date)))].sort((a, b) => b - a)

/** A season is a calendar year: Crazy 8's in January 2027 belongs to 2027. */
export function seasonOfDate(iso: string): number {
  return parseInt(iso.slice(0, 4), 10)
}

/**
 * Season of a published result. All seasons share the Firestore collection
 * `results_2026` (the name is historical — security rules allow only that one),
 * so readers must filter by season or two years get added together.
 */
export function seasonOfInstance(instanceId: string): number {
  const event = EVENT_INSTANCES.find(e => e.id === instanceId)
  if (event) return seasonOfDate(event.date)
  return parseInt(instanceId.match(/\b(20\d\d)\b/)?.[1] ?? '2026', 10)
}

/** Everything that counts toward a season's standings, in date order. */
export function scoringEvents(season: number) {
  return EVENT_INSTANCES
    .filter(e => seasonOfDate(e.date) === season && e.typeSlug !== 'awards' && e.status !== 'season-finale')
    .sort((a, b) => a.date.localeCompare(b.date))
}
