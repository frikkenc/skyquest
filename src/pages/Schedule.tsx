import { useState } from 'react'
import { Link } from 'react-router-dom'
import Nav from '../components/Nav'
import Footer from '../components/Footer'
import EventBadge from '../components/EventBadge'
import StatusPill from '../components/StatusPill'
import NotifyMeModal from '../components/NotifyMeModal'
import EventCTA from '../components/EventCTA'
import { EVENT_TYPES } from '../data/mockData'
import { useLiveEventList } from '../hooks/useLiveEventList'
import { CURRENT_SEASON, SEASONS, seasonOfDate } from '../utils/season'
import type { EventInstance } from '../types'
import styles from './Schedule.module.css'

function getMonthLabel(iso: string) {
  const d = new Date(iso + 'T12:00:00')
  return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }).toUpperCase()
}

function formatDate(iso: string) {
  const d = new Date(iso + 'T12:00:00')
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }).toUpperCase()
}

function getEventDescription(evt: EventInstance) {
  if (evt.oneLiner) return evt.oneLiner
  const type = EVENT_TYPES.find(t => t.slug === evt.typeSlug)
  return type?.description ?? ''
}

export default function Schedule() {
  const [notifyEvent, setNotifyEvent] = useState<string | null>(null)

  // useLiveEventList returns the EVENT_INSTANCES mock list with Fury Reg
  // status (admins only) and Firestore eventConfig overrides (everyone)
  // merged on top. Same shape as before — drop-in.
  const { events } = useLiveEventList()

  // Current season first; earlier seasons follow so their results stay reachable.
  const seasons = SEASONS.map(season => {
    const months: { month: string; events: EventInstance[] }[] = []
    events.filter(e => seasonOfDate(e.date) === season).forEach(evt => {
      const month = getMonthLabel(evt.date)
      const existing = months.find(g => g.month === month)
      if (existing) existing.events.push(evt)
      else months.push({ month, events: [evt] })
    })
    return { season, months }
  })

  return (
    <>
      <Nav />
      <div className="wrap" style={{ paddingTop: 48 }}>
        <h1 className="display" style={{ fontSize: 'clamp(26px, 6vw, 46px)' }}>{CURRENT_SEASON} Season Schedule</h1>
        <p style={{ color: 'var(--sq-gray)', marginTop: 8, maxWidth: 680, lineHeight: 1.6, fontSize: 'clamp(13px, 3.5vw, 16px)' }}>
          Two dropzones. One scoreboard. Sign up for one, sign up for all — every result rolls up to the season leaderboard.
        </p>

        {seasons.map(({ season, months }) => (
          <section key={season}>
            {season !== CURRENT_SEASON && (
              <h2 className="display" style={{ fontSize: 'clamp(22px, 5vw, 34px)', marginTop: 64 }}>{season} Season</h2>
            )}
            {months.map(group => (
          <div key={group.month}>
            <div className={styles.monthTitle}>★ {group.month}</div>
            {group.events.map(evt => (
              <div
                key={evt.id}
                className={`card ${styles.eventCard}`}
                style={{
                  opacity: evt.status === 'complete' ? 0.75 : 1,
                  borderColor: evt.status === 'season-finale' ? 'var(--sq-yellow)' : undefined,
                }}
              >
                <EventBadge slug={evt.typeSlug} size={90} />
                <div className={styles.eventMeta}>
                  <h3><Link to={`/events/${evt.typeSlug}/${evt.id}`} style={{ color: 'inherit', textDecoration: 'none' }} className={styles.eventNameLink}>{evt.name}</Link></h3>
                  <div className={styles.sub}>
                    {getEventDescription(evt)} · <StatusPill status={evt.status} evt={evt} />
                  </div>
                </div>
                <div className={styles.eventActions}>
                  <div className={styles.date}>{formatDate(evt.date)}</div>
                  <div className={styles.dz}>{evt.dropzone}</div>
                  <EventCTA evt={evt} onNotifyMe={setNotifyEvent} />
                </div>
              </div>
            ))}
          </div>
            ))}
          </section>
        ))}
      </div>
      <Footer />

      {notifyEvent && (
        <NotifyMeModal
          eventName={notifyEvent}
          onClose={() => setNotifyEvent(null)}
        />
      )}
    </>
  )
}
