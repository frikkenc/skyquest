import { useState } from 'react'
import { Link } from 'react-router-dom'
import Nav from '../components/Nav'
import Footer from '../components/Footer'
import EventBadge from '../components/EventBadge'
import StatusPill from '../components/StatusPill'
import NotifyMeModal from '../components/NotifyMeModal'
import EventCTA from '../components/EventCTA'
import { useLiveEventList } from '../hooks/useLiveEventList'
import { CURRENT_SEASON, scoringEvents, seasonOfDate, seasonOfInstance } from '../utils/season'
import type { LeaderboardEntry, PublishedEventResult } from '../types'
import styles from './Landing.module.css'

// Mirrors Leaderboard.tsx: published results live in localStorage during the mock-data phase.
function loadPublishedCount(): number {
  try {
    const raw = JSON.parse(localStorage.getItem('sq-results-2026') ?? '[]') as PublishedEventResult[]
    return Array.isArray(raw) ? raw.filter(r => seasonOfInstance(r.instanceId) === CURRENT_SEASON).length : 0
  } catch { return 0 }
}

// Total scoring events for the season = everything except the awards finale.
const TOTAL_SCORING_EVENTS = scoringEvents(CURRENT_SEASON).length

function formatDate(iso: string) {
  const d = new Date(iso + 'T12:00:00')
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }).toUpperCase()
}

export default function Landing() {
  const [notifyEvent, setNotifyEvent] = useState<string | null>(null)
  const scoredCount = loadPublishedCount()
  // Same source as Schedule — mock with Fury + Firestore overrides merged on.
  const { events: allEvents } = useLiveEventList()
  const events = allEvents.filter(e => seasonOfDate(e.date) === CURRENT_SEASON)

  return (
    <>
      <Nav />

      {/* Season hero — full-bleed photo backdrop with text overlay */}
      <section className={styles.seasonHero}>
        <picture className={styles.seasonHeroBg}>
          <source
            media="(min-width: 768px)"
            type="image/webp"
            srcSet="/img/06_hero_4way_clouds__hero-21x9.webp"
          />
          <source
            media="(min-width: 768px)"
            srcSet="/img/06_hero_4way_clouds__hero-21x9.jpg"
          />
          <source
            type="image/webp"
            srcSet="/img/06_hero_4way_clouds__hero-21x9-mobile.webp"
          />
          <img
            src="/img/06_hero_4way_clouds__hero-21x9-mobile.jpg"
            alt="4-way formation skydive in clouds over Skydive Perris"
            loading="eager"
            decoding="async"
          />
        </picture>
        <div className={styles.seasonHeroOverlay} aria-hidden="true" />
        <div className={`wrap ${styles.seasonHeroInner}`}>
          <img
            src="/logos/skyquest-master.png"
            alt="SoCal SkyQuest"
            className={styles.seasonLogo}
          />
          <div className={styles.seasonText}>
            <div className={styles.eyebrow}>★ {CURRENT_SEASON} SEASON · NOW LIVE ★</div>
            <h1 className={styles.h1}>
              One league. <span className={styles.red}>One scoreboard.</span> Every jump counts.
            </h1>
            <p className={styles.tagline}>
              Southern California's formation skydiving league. Sign up solo — we build your team.
            </p>
          </div>
        </div>
      </section>

      <div className="wrap">
        {/* Event tiles — the whole point of the page */}
        <div className={styles.sectionLabel}>{CURRENT_SEASON} Events</div>
        <div className={styles.eventGrid}>
          {events.map(evt => (
            <Link
              key={evt.id}
              to={`/events/${evt.typeSlug}/${evt.id}`}
              className={styles.eventTile}
              style={{
                borderColor: evt.status === 'season-finale' ? 'var(--sq-yellow)' : undefined,
                opacity: evt.status === 'complete' ? 0.72 : 1,
              }}
            >
              <div className={styles.tileBadge}>
                <EventBadge slug={evt.typeSlug} size={56} />
              </div>
              <div className={styles.tileName}>{evt.name}</div>
              <div className={styles.tileMeta}>
                {formatDate(evt.date)} · {evt.dropzone}
              </div>
              {evt.shortTagline && (
                <div className={styles.tileTagline}>{evt.shortTagline}</div>
              )}
              <div className={styles.tileFooter} onClick={e => e.preventDefault()}>
                {evt.status !== 'season-finale' && <StatusPill status={evt.status} evt={evt} />}
                <EventCTA evt={evt} onNotifyMe={setNotifyEvent} />
              </div>
            </Link>
          ))}
        </div>

        {/* League at a glance */}
        <div className={styles.sectionLabel}>How It Works</div>
        <div className="grid grid-3">
          <div className="card">
            <h3 className={styles.pillarTitle}>Bring Your Team or Sign Up Solo</h3>
            <p className={styles.pillarBody}>Sign up solo — we build your team.</p>
          </div>
          <div className="card">
            <h3 className={styles.pillarTitle}>One Scoreboard All Season</h3>
            <p className={styles.pillarBody}>Every event rolls into one ranking. Fly one meet or all of them — it all counts.</p>
          </div>
          <div className="card">
            <h3 className={styles.pillarTitle}>Swanky Year-End Awards</h3>
            <p className={styles.pillarBody}>Season closes at the Bombshelter. Divisional medals, most epic fail, live voting. Free and open to all. Fancy dress optional.</p>
          </div>
        </div>

        {/* Leaderboard preview */}
        <div className={styles.sectionLabel}>Top of the Board</div>
        <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
          <div style={{ padding: '10px 16px 0', color: 'var(--sq-gray)', fontSize: 12, letterSpacing: '0.05em', textTransform: 'uppercase' }}>
            Through {scoredCount} of {TOTAL_SCORING_EVENTS} scoring events · AAA
          </div>
          <table className="lb">
            <thead>
              <tr><th>#</th><th>Team</th><th>Events</th><th>Pts</th></tr>
            </thead>
            <tbody>
              {([] as LeaderboardEntry[]).slice(0, 5).map(entry => (
                <tr key={entry.teamId}>
                  <td className={`rank ${entry.rank <= 3 ? `rank-${entry.rank}` : ''}`}>{entry.rank}</td>
                  <td>{entry.teamName}</td>
                  <td>{entry.eventsAttended.length}</td>
                  <td className="pts">{entry.totalPoints}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ textAlign: 'center', padding: '16px' }}>
            <Link to="/leaderboard" className="btn btn-ghost btn-sm">Full Leaderboard</Link>
          </div>
        </div>
      </div>

      {/* Stripe CTA */}
      <div className={styles.stripe}>
        <div className={`wrap ${styles.stripeInner}`}>
          <h2>Just Sign Up to Team Up.</h2>
          <Link to="/schedule" className="btn btn-ghost">See All Events</Link>
        </div>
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
