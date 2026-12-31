import { useState, useRef, useEffect, useMemo } from 'react'
import { doc, getDoc, setDoc, onSnapshot } from 'firebase/firestore'
import { db } from '../../firebase'
import { EVENT_INSTANCES, EVENT_RESULTS } from '../../data/mockData'
import { loadTeamingDoc } from '../../hooks/useTeamingDoc'
import type { Division, TeamResult, TeamRegistration, TeamingDoc, PublishedEventResult, PublishedTeamResult, IndividualJppStanding } from '../../types'
import styles from './AdminEventInstance.module.css'
import AdminScoresPokerRun from './AdminScoresPokerRun'
import AdminScoresCrazy8 from './AdminScoresCrazy8'

const MAX_ROUNDS = 20
const DEFAULT_ROUNDS = 10
const SCORE_DIVS: Division[] = ['AAA', 'AA', 'A', 'Rookie']

type RoundStatus = 'ok' | 'weather' | 'choice'
type JumpData = Record<string, number[]>  // assignmentId → per-member counts
type DzData = Record<string, 'Perris' | 'Elsinore'>

// `entered` distinguishes a real 0-point round from a blank cell. Without it a
// team that genuinely scores 0 in a round is indistinguishable from one that
// hasn't been scored yet — both render as '—' and drop out of every
// has-a-score check. Optional so grids restored from older caches/published
// docs (which carry only pts/busts) still read correctly via hasEntry().
interface REntry { pts: number; busts: number; entered?: boolean }

// A round counts as entered if it was explicitly typed (entered === true) or
// carries any points/busts (back-compat for data saved before `entered`).
function hasEntry(e: REntry): boolean {
  return e.entered === true || e.pts > 0 || e.busts > 0
}
interface ScoredTeam {
  teamId: string
  teamName: string
  members: { id: string; name: string }[]
  division: Division
  rounds: REntry[]
}

function parseScore(val: string): REntry {
  const t = val.trim()
  if (!t || t === '—') return { pts: 0, busts: 0, entered: false }
  const s = t.split('/')
  return {
    pts: Math.max(0, parseInt(s[0]) || 0),
    busts: Math.max(0, parseInt(s[1] ?? '0') || 0),
    entered: true,
  }
}

function fmtScore(e: REntry): string {
  if (!hasEntry(e)) return '—'
  return e.busts > 0 ? `${e.pts}(${e.busts})` : `${e.pts}`
}

function initTeams(results: TeamResult[]): ScoredTeam[] {
  return results.map(r => ({
    teamId: r.teamId,
    teamName: r.teamName,
    members: r.members,
    division: r.division,
    rounds: Array.from({ length: MAX_ROUNDS }, (_, i) => ({
      pts: r.roundScores[i] ?? 0,
      busts: r.roundBusts?.[i] ?? 0,
      entered: i < r.roundScores.length,
    })),
  }))
}

function initDuelingTeams(_instanceId: string): ScoredTeam[] {
  const allRegs: TeamRegistration[] = []
  const regById = Object.fromEntries(allRegs.map(r => [r.id, r])) as Record<string, TeamRegistration>
  const assignments: { id: string; teamName?: string; memberIds: string[] }[] = []
  return assignments.map((a, i) => ({
    teamId: a.id,
    teamName: a.teamName || `Team ${i + 1}`,
    members: a.memberIds
      .map(id => regById[id]?.members[0])
      .filter(Boolean) as { id: string; name: string }[],
    division: 'Open' as Division,
    rounds: Array.from({ length: MAX_ROUNDS }, () => ({ pts: 0, busts: 0 })),
  }))
}

/**
 * Build the scoring grid from the teams built on the Teaming tab.
 *
 * Until this existed the grid seeded only from EVENT_RESULTS — a mock-data
 * constant that has an entry for exactly one event — so every real meet opened
 * the Scores tab to an empty grid with no way to get teams in but a CSV.
 *
 * Order is the saved teaming order, so team numbers match the load sheet and
 * the whiteboard. Divisions come from the Teaming tab; anything outside the
 * scored set would be filtered out of every division block and vanish, so it
 * falls back to 'A' and the caller is told how many that hit.
 */
function teamsFromTeaming(tdoc: TeamingDoc): { teams: ScoredTeam[]; missingDivision: number } {
  let missingDivision = 0
  const teams = tdoc.groups
    .filter(g => g.memberIds.length > 0)
    .map((g, i) => {
      const members = g.memberIds
        // The video person doesn't score. When they're also rostered on the
        // team they'd otherwise be published as a scoring member, and the
        // season individual standings credit every listed member with the
        // team's full points (Leaderboard.computeIndividual) — so filming a
        // team earned you the same points as flying it. Team size is NOT
        // capped here: alternates are legitimate extra members.
        .filter(id => id !== g.videoMemberId)
        // Legal name wins for published results — the season standings join
        // jumpers by name, so publishing "Tickle" here and "Mike Teague"
        // elsewhere splits one person into two.
        .map(id => ({ id, name: tdoc.memberLegalNames?.[id] || tdoc.memberNames[id] }))
        .filter((m): m is { id: string; name: string } => Boolean(m.name))
      const autoName = members.map(m => m.name.split(' ')[0]).join('-')
      const div = g.division && SCORE_DIVS.includes(g.division) ? g.division : null
      if (!div) missingDivision += 1
      return {
        teamId: g.id,
        teamName: g.customName || autoName || `Team ${i + 1}`,
        members,
        division: div ?? 'A',
        rounds: Array.from({ length: MAX_ROUNDS }, () => ({ pts: 0, busts: 0 })),
      }
    })
  return { teams, missingDivision }
}

// Entered scores used to live only in component state. The admin tabs render
// conditionally, so switching to Printables and back unmounted this component
// and silently threw away everything typed — and "Save Scores" only flipped a
// label. Cache on every edit, same as the Poker Run and Crazy 8s tabs.
interface ScoresCache {
  teams: ScoredTeam[]
  statuses: RoundStatus[]
  hasJumpoff: boolean
}

function scoresKey(instanceId: string) {
  return `sq-scores-${instanceId}`
}

function loadScores(instanceId: string): ScoresCache | null {
  try {
    const raw = localStorage.getItem(scoresKey(instanceId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as ScoresCache
    if (!Array.isArray(parsed?.teams)) return null
    return parsed
  } catch { return null }
}

function saveScores(instanceId: string, cache: ScoresCache) {
  try { localStorage.setItem(scoresKey(instanceId), JSON.stringify(cache)) } catch { /* quota */ }
}

function loadJumpData(instanceId: string): JumpData {
  try { return JSON.parse(localStorage.getItem(`sq-jumps-${instanceId}`) ?? '{}') }
  catch { return {} }
}

function loadDzData(instanceId: string): DzData {
  try { return JSON.parse(localStorage.getItem(`sq-dz-${instanceId}`) ?? '{}') }
  catch { return {} }
}

function loadTiebreaks(instanceId: string): Record<string, number> {
  try { return JSON.parse(localStorage.getItem(`sq-tb-${instanceId}`) ?? '{}') }
  catch { return {} }
}

function loadRoundCount(instanceId: string, defaultVal: number): number {
  try { return parseInt(localStorage.getItem(`sq-rounds-${instanceId}`) ?? '') || defaultVal }
  catch { return defaultVal }
}

// PublishedTeamResult.rankingPoints is required by the type but no longer
// meaningful — the public leaderboard ignores it and scores on rawScore
// (team adjusted total) directly. Keep the field set to 0 for now so we
// stop emitting fictional placement numbers.
const PLACEHOLDER_RANKING_POINTS = 0

export default function ScoresTab({ eventTypeSlug, instanceId }: { eventTypeSlug: string; instanceId: string }) {
  const isDueling = eventTypeSlug === 'dueling-dzs'
  const defaultRounds = isDueling ? 8 : DEFAULT_ROUNDS

  const cached = useMemo(() => loadScores(instanceId), [instanceId])

  const [roundCount, setRoundCount] = useState(() => loadRoundCount(instanceId, defaultRounds))
  const [statuses, setStatuses] = useState<RoundStatus[]>(cached?.statuses ?? Array(MAX_ROUNDS).fill('ok'))
  const [hasJumpoff, setHasJumpoff] = useState(cached?.hasJumpoff ?? false)
  const [teams, setTeams] = useState<ScoredTeam[]>(() =>
    cached?.teams ?? (isDueling ? initDuelingTeams(instanceId) : initTeams(EVENT_RESULTS[instanceId] ?? []))
  )
  const [seedNote, setSeedNote] = useState<string | null>(null)
  const [editCell, setEditCell] = useState<{ tid: string; ri: number } | null>(null)
  const [editVal, setEditVal] = useState('')
  const [saved, setSaved] = useState(false)
  const [showRules, setShowRules] = useState(false)
  const [photoMode, setPhotoMode] = useState(false)
  const [photoUploaded, setPhotoUploaded] = useState(false)
  const [photoProcessing, setPhotoProcessing] = useState(false)
  const [jumpData, setJumpData] = useState<JumpData>(() => isDueling ? loadJumpData(instanceId) : {})
  // The teaming doc gives the per-team member order (incl. the videographer) so
  // positional jump numbers map back to named jumpers for the individual JPP
  // side competition. Loaded for Dueling only.
  const [duelingTdoc, setDuelingTdoc] = useState<TeamingDoc | null>(null)
  const [dzData, setDzData] = useState<DzData>(() => isDueling ? loadDzData(instanceId) : {})
  const [manualTiebreak, setManualTiebreak] = useState<Record<string, number>>(() => loadTiebreaks(instanceId))
  const [linkCopied, setLinkCopied] = useState(false)
  const [published, setPublished] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const checkinUrl = `${window.location.origin}/checkin/${instanceId}`

  // Cache every edit. Skip the mount render — that's just the loaded state
  // echoing back, and writing it would stamp an empty grid over a real cache
  // if the seed below hasn't landed yet.
  const firstRender = useRef(true)
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return }
    saveScores(instanceId, { teams, statuses, hasJumpoff })
  }, [teams, statuses, hasJumpoff, instanceId])

  // Nothing cached and nothing seeded → restore. Two sources, in order:
  //   1. The published results doc — it carries the full round grid, so a
  //      published event's scores come back even when localStorage is gone
  //      (different machine, cleared cache). Publishing must never be the
  //      thing that loses the scores.
  //   2. The Teaming tab (fresh grid, no scores entered yet).
  // Only fires on a genuinely empty grid, so it can't stomp entered scores;
  // re-pulling later is the explicit button below.
  useEffect(() => {
    // A cached-but-scoreless grid (e.g. the Teaming seed ran and got saved
    // before anything was typed) must not block the restore — published data
    // always beats an empty grid, never a grid someone typed into.
    const gridHasScores = teams.some(t => t.rounds.some(hasEntry))
    if (gridHasScores) return
    let cancelled = false

    async function restore() {
      const snap = await getDoc(doc(db, 'results_2026', instanceId)).catch(() => null)
      if (cancelled) return
      const result = snap?.exists() ? (snap.data() as PublishedEventResult) : null
      const withRounds = (result?.teams ?? []).filter(t => (t.roundScores?.length ?? 0) > 0)
      if (result && withRounds.length > 0) {
        setTeams(withRounds.map(t => ({
          teamId: t.teamId, teamName: t.teamName, members: t.members, division: t.division,
          rounds: Array.from({ length: MAX_ROUNDS }, (_, i) => ({
            pts: t.roundScores?.[i] ?? 0,
            busts: t.roundBusts?.[i] ?? 0,
            // Every slot the published grid carried is a real, entered round
            // (including genuine 0s) — mark it so it doesn't render as blank.
            entered: i < (t.roundScores?.length ?? 0),
          })),
        })))
        setStatuses(Array.from({ length: MAX_ROUNDS }, (_, i) => result.roundStatuses?.[i] ?? 'ok'))
        if (result.roundCount) setRoundCount(result.roundCount)
        if (typeof result.hasJumpoff === 'boolean') setHasJumpoff(result.hasJumpoff)
        setPublished(true)
        setSaved(true)
        setSeedNote(`Restored ${withRounds.length} teams from the published results.`)
        return
      }

      // Teaming seed only makes sense for a truly empty grid. Dueling seeds
      // from Teaming too — initDuelingTeams is a stub returning [], so without
      // this the Dueling grid could never populate from the built teams.
      if (cached || teams.length > 0) return
      const tdoc = await loadTeamingDoc(instanceId).catch(() => null)
      if (cancelled || !tdoc) return
      const { teams: pulled, missingDivision } = teamsFromTeaming(tdoc)
      if (!pulled.length) return
      setTeams(pulled)
      setSeedNote(
        `Loaded ${pulled.length} teams from the Teaming tab.` +
        (missingDivision ? ` ${missingDivision} had no division set and were put in A — fix them on the Teaming tab and re-pull.` : '')
      )
    }

    restore()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instanceId])

  // Auto-reconcile the grid against the Teaming tab on load. Teaming owns which
  // teams exist, their names, rosters and order; the grid owns only the scores.
  // The restore effect above bails the moment any score exists, so a grid that
  // was seeded while teams were still being built (or before a rename) would
  // otherwise stay frozen on stale teams with no way to refresh — exactly the
  // Dueling case where auto-names and half-built rosters persisted after the
  // teams were cleaned up. Scores are carried over by team id, so nothing
  // entered is lost when the ids still match; stale phantom teams drop out.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      // Published results are the source of truth for a published grid — don't
      // override them with Teaming. (A live, unpublished meet has no such doc.)
      const pub = await getDoc(doc(db, 'results_2026', instanceId)).catch(() => null)
      if (cancelled) return
      const pubTeams = pub?.exists() ? ((pub.data() as PublishedEventResult).teams ?? []) : []
      if (pubTeams.some(t => (t.roundScores?.length ?? 0) > 0)) return

      const tdoc = await loadTeamingDoc(instanceId).catch(() => null)
      if (cancelled || !tdoc) return
      const { teams: pulled } = teamsFromTeaming(tdoc)
      if (!pulled.length) return

      setTeams(prev => {
        // Only touch the grid if it actually drifted from Teaming: a different
        // set of teams, a rename, a reorder or a changed roster. A matching
        // grid is left untouched so nothing flickers mid-scoring.
        const drifted =
          prev.length !== pulled.length ||
          pulled.some((p, i) => {
            const q = prev[i]
            if (!q || q.teamId !== p.teamId || q.teamName !== p.teamName) return true
            return p.members.map(m => m.id).join(',') !== q.members.map(m => m.id).join(',')
          })
        if (!drifted) return prev
        const existing = new Map(prev.map(t => [t.teamId, t]))
        return pulled.map(p => {
          const prevT = existing.get(p.teamId)
          return prevT ? { ...p, rounds: prevT.rounds } : p
        })
      })
      setSeedNote(`Synced teams from the Teaming tab. Entered scores were kept where the team still exists.`)
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instanceId])

  // Keep the teaming doc around for Dueling so the individual JPP side comp can
  // map positional jump numbers → named jumpers and skip the videographer.
  useEffect(() => {
    if (!isDueling) { setDuelingTdoc(null); return }
    let cancelled = false
    loadTeamingDoc(instanceId).then(t => { if (!cancelled) setDuelingTdoc(t) }).catch(() => {})
    return () => { cancelled = true }
  }, [instanceId, isDueling])

  /** Re-pull teams, keeping any scores already entered (matched on team id). */
  async function pullFromTeaming() {
    const tdoc = await loadTeamingDoc(instanceId).catch(() => null)
    if (!tdoc) { setSeedNote('Could not read the Teaming tab.'); return }
    setDuelingTdoc(tdoc)
    const { teams: pulled, missingDivision } = teamsFromTeaming(tdoc)
    if (!pulled.length) { setSeedNote('No teams saved on the Teaming tab yet.'); return }
    const existing = new Map(teams.map(t => [t.teamId, t]))
    const merged = pulled.map(p => {
      const prev = existing.get(p.teamId)
      // Name and division are re-read from Teaming; only the scores are kept.
      return prev ? { ...p, rounds: prev.rounds } : p
    })
    setTeams(merged)
    setSaved(false)
    setSeedNote(
      `Re-pulled ${merged.length} teams; entered scores kept.` +
      (missingDivision ? ` ${missingDivision} still have no division.` : '')
    )
  }

  // ── Helpers ──────────────────────────────────────────────────────────────────

  function effectiveTotal(t: ScoredTeam) {
    let sum = 0
    for (let i = 0; i < roundCount; i++) {
      if (statuses[i] !== 'weather') sum += t.rounds[i]?.pts ?? 0
    }
    if (hasJumpoff) sum += t.rounds[roundCount]?.pts ?? 0
    return sum
  }

  // The authoritative ranking comparator — applies the published tiebreaker
  // order, not just the total. Before this, equal-total teams were left in
  // whatever order they happened to be in (the "why is the 8-point team with a
  // 4 in the last round ranked below a 3?" bug). Order:
  //   0. higher total first
  //   1. jump-off round (if one was flown)
  //   2. highest single-round score working backward, last round → R1 (weather
  //      rounds skipped) — the first round they differ decides it
  //   3/4. fastest time / judge decision — the manual ▲▼ override
  function compareTeamsForRank(a: ScoredTeam, b: ScoredTeam): number {
    const byTotal = effectiveTotal(b) - effectiveTotal(a)
    if (byTotal !== 0) return byTotal
    if (hasJumpoff) {
      const byJo = (b.rounds[roundCount]?.pts ?? 0) - (a.rounds[roundCount]?.pts ?? 0)
      if (byJo !== 0) return byJo
    }
    for (let r = roundCount - 1; r >= 0; r--) {
      if (statuses[r] === 'weather') continue
      const d = (b.rounds[r]?.pts ?? 0) - (a.rounds[r]?.pts ?? 0)
      if (d !== 0) return d
    }
    return (manualTiebreak[a.teamId] ?? 0) - (manualTiebreak[b.teamId] ?? 0)
  }

  // Individual "jumps per point" side competition (Dueling only): each competing
  // jumper's own jump number against the points their team scored. Jump numbers
  // are stored per team as a positional array in teaming memberIds order (incl.
  // the videographer), so we zip against the teaming doc's memberIds and drop
  // the video slot. Ranked across all jumpers, highest JPP first; top 6 win.
  function individualJppStandings(): IndividualJppStanding[] {
    if (!duelingTdoc) return []
    const scoreByTeam = new Map(teams.map(t => [t.teamId, effectiveTotal(t)]))
    const rows: Omit<IndividualJppStanding, 'rank'>[] = []
    for (const g of duelingTdoc.groups) {
      const teamScore = scoreByTeam.get(g.id)
      if (teamScore == null) continue
      const arr = jumpData[g.id] ?? []
      g.memberIds.forEach((mid, i) => {
        if (mid === g.videoMemberId) return            // videographer doesn't compete
        const jumps = arr[i] ?? 0
        if (jumps <= 0) return                         // no jump number submitted yet
        const name = duelingTdoc.memberLegalNames?.[mid] || duelingTdoc.memberNames[mid] || 'Unknown'
        rows.push({ name, teamName: g.customName || '—', teamScore, jumps, jpp: Math.round((teamScore / jumps) * 10000) / 10000 })
      })
    }
    rows.sort((a, b) => b.jpp - a.jpp)
    return rows.map((r, i) => ({ ...r, rank: i + 1 }))
  }

  function cycleStatus(i: number) {
    setStatuses(prev => {
      const next = [...prev]
      next[i] = next[i] === 'ok' ? 'weather' : next[i] === 'weather' ? 'choice' : 'ok'
      return next
    })
    setSaved(false)
  }

  function commit() {
    if (!editCell) return
    const entry = parseScore(editVal)
    setTeams(prev => prev.map(t =>
      t.teamId !== editCell.tid ? t
        : { ...t, rounds: t.rounds.map((r, i) => i === editCell.ri ? entry : r) }
    ))
    setSaved(false)
    setEditCell(null)
    setEditVal('')
  }

  function startEdit(tid: string, ri: number) {
    if (editCell?.tid !== tid || editCell?.ri !== ri) commit()
    const t = teams.find(x => x.teamId === tid)!
    const e = t.rounds[ri]
    setEditCell({ tid, ri })
    setEditVal(!hasEntry(e) ? '' : e.busts ? `${e.pts}/${e.busts}` : `${e.pts}`)
  }

  function onKey(e: React.KeyboardEvent, tid: string, ri: number) {
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      commit()
      const maxRi = hasJumpoff ? roundCount : roundCount - 1
      if (ri < maxRi) { startEdit(tid, ri + 1); return }
      const allIds = teams.map(t => t.teamId)
      const next = allIds[allIds.indexOf(tid) + 1]
      if (next) startEdit(next, 0)
    }
    if (e.key === 'Escape') { setEditCell(null); setEditVal('') }
  }

  function getRank(val: number, sorted: { total: number; jpp?: number | null }[], useJpp: boolean) {
    if (useJpp) {
      const jpp = (sorted.find(t => t.total === val) as { jpp?: number | null })?.jpp ?? null
      if (jpp === null) return sorted.filter(t => (t as { jpp?: number | null }).jpp !== null).length + 1
      return sorted.filter(t => ((t as { jpp?: number | null }).jpp ?? -Infinity) > jpp).length + 1
    }
    return sorted.filter(t => t.total > val).length + 1
  }

  function findTbRound(a: ScoredTeam, b: ScoredTeam): number | null {
    for (let r = roundCount - 1; r >= 0; r--) {
      if (statuses[r] === 'weather') continue
      if ((a.rounds[r]?.pts ?? 0) !== (b.rounds[r]?.pts ?? 0)) return r
    }
    return null
  }

  function copyCheckinLink() {
    navigator.clipboard.writeText(checkinUrl).then(() => {
      setLinkCopied(true)
      setTimeout(() => setLinkCopied(false), 2000)
    })
  }

  // Jump numbers live in Firestore `jumps/{instanceId}` so every admin device
  // sees the same JPP (localStorage-only stranded them in one browser). Keep a
  // localStorage mirror so an offline reload still shows the last-known numbers.
  useEffect(() => {
    if (!isDueling) return
    const unsub = onSnapshot(doc(db, 'jumps', instanceId), snap => {
      const remote = snap.exists() ? ((snap.data() as { teams?: JumpData }).teams ?? {}) : {}
      setJumpData(remote)
      try { localStorage.setItem(`sq-jumps-${instanceId}`, JSON.stringify(remote)) } catch { /* quota */ }
    }, () => { /* offline / permission — keep the localStorage copy already loaded */ })
    return () => unsub()
  }, [instanceId, isDueling])

  function refreshJumps() {
    setJumpData(loadJumpData(instanceId))
  }

  function adjustTiebreak(teamId: string, delta: number) {
    setManualTiebreak(prev => {
      const next = { ...prev, [teamId]: (prev[teamId] ?? 0) + delta }
      localStorage.setItem(`sq-tb-${instanceId}`, JSON.stringify(next))
      return next
    })
  }

  function setTeamDz(teamId: string, dz: 'Perris' | 'Elsinore') {
    setDzData(prev => {
      const next = { ...prev, [teamId]: dz }
      localStorage.setItem(`sq-dz-${instanceId}`, JSON.stringify(next))
      return next
    })
  }

  function publishResults() {
    const event = EVENT_INSTANCES.find(e => e.id === instanceId)
    const publishedTeams: PublishedTeamResult[] = []

    // Publish the raw grid alongside the totals: the public results table
    // renders round-by-round from it, and the admin grid restores from it
    // when localStorage is gone (other machine, cleared cache, post-publish).
    const gridLen = roundCount + (hasJumpoff ? 1 : 0)
    const roundsOf = (t: ScoredTeam) => ({
      roundScores: t.rounds.slice(0, gridLen).map(r => r.pts),
      roundBusts: t.rounds.slice(0, gridLen).map(r => r.busts),
    })

    if (isDueling) {
      // Team leaderboard ranks by SCORE (the main competition), ties broken by
      // compareTeamsForRank. JPP is a separate INDIVIDUAL side comp, below.
      const dt = teams
        .map(t => ({ ...t, total: effectiveTotal(t) }))
        .sort(compareTeamsForRank)
      dt.forEach((t, i) => publishedTeams.push({
        rank: i + 1, teamId: t.teamId, teamName: t.teamName,
        members: t.members, division: 'Open',
        rawScore: t.total,
        rankingPoints: PLACEHOLDER_RANKING_POINTS,
        ...roundsOf(t),
      }))
    } else {
      for (const div of SCORE_DIVS) {
        const dt = teams
          .filter(t => t.division === div)
          .map(t => ({ ...t, total: effectiveTotal(t) }))
          .sort(compareTeamsForRank)
        dt.forEach((t, i) => publishedTeams.push({
          rank: i + 1, teamId: t.teamId, teamName: t.teamName,
          members: t.members, division: div,
          rawScore: t.total,
          rankingPoints: PLACEHOLDER_RANKING_POINTS,
          ...roundsOf(t),
        }))
      }
    }

    const result: PublishedEventResult = {
      instanceId,
      eventName: event?.name ?? instanceId,
      date: event?.date ?? '',
      teams: publishedTeams,
      roundCount,
      roundStatuses: statuses.slice(0, roundCount),
      hasJumpoff,
      // Freeze the individual jumps-per-point standings so the public page can
      // show them without the auth-gated jump numbers (Dueling only; [] else).
      ...(isDueling ? { individualJpp: individualJppStandings() } : {}),
    }

    // Keep localStorage as local cache
    const existing: PublishedEventResult[] = JSON.parse(localStorage.getItem('sq-results-2026') ?? '[]')
    const updated = [...existing.filter(r => r.instanceId !== instanceId), result]
    localStorage.setItem('sq-results-2026', JSON.stringify(updated))
    // Write to Firestore so the public leaderboard updates.
    setDoc(doc(db, 'results_2026', instanceId), result).catch(console.error)
    // Publishing results = event is over. Flip the eventConfig status to
    // 'complete' so the schedule and admin header stop showing "REG OPEN"
    // for a meet that's already happened.
    setDoc(doc(db, 'eventConfig', instanceId), { status: 'complete' }, { merge: true }).catch(console.error)
    setPublished(true)
    setSaved(true)
  }

  // ── Early exits ──────────────────────────────────────────────────────────────

  if (eventTypeSlug === 'poker-run') {
    return <AdminScoresPokerRun instanceId={instanceId} />
  }

  // Crazy 8s isn't scored per round — teams trade formation cards for menu
  // combos at the end of the day, so it gets its own cash-in tally.
  if (eventTypeSlug === 'crazy8s') {
    return <AdminScoresCrazy8 instanceId={instanceId} />
  }

  const statusIcon = (s: RoundStatus) => s === 'weather' ? ' ☁' : s === 'choice' ? ' ?' : ''
  const statusMuted = (s: RoundStatus) => s !== 'ok'

  // ── Shared score table renderer ──────────────────────────────────────────────

  function renderScoreTable(
    dt: (ScoredTeam & { total: number; jpp?: number | null })[],
    useJpp = false
  ) {
    const tieMap = new Map<string, string[]>()
    const byKey = new Map<string, string[]>()
    dt.forEach(t => {
      const key = useJpp && t.jpp != null ? String(t.jpp) : String(t.total)
      const ids = byKey.get(key) ?? []
      ids.push(t.teamId)
      byKey.set(key, ids)
    })
    byKey.forEach(ids => {
      if (ids.length > 1) ids.forEach(id => tieMap.set(id, ids.filter(x => x !== id)))
    })

    return (
      <div className={styles.scoreGridWrap}>
        <table className={styles.scoreGrid}>
          <thead>
            <tr>
              <th style={{ textAlign: 'left', width: 36 }}>#</th>
              <th style={{ textAlign: 'left', minWidth: 150 }}>Team</th>
              {Array.from({ length: roundCount }, (_, i) => (
                <th key={i}
                  style={{ textAlign: 'center', width: 50, fontSize: 10, cursor: 'pointer', userSelect: 'none', color: statusMuted(statuses[i]) ? 'var(--adm-mute)' : undefined }}
                  onClick={() => cycleStatus(i)}
                  title="Click to cycle: OK → Weather ☁ → Choice ?"
                >
                  R{i + 1}{statusIcon(statuses[i])}
                </th>
              ))}
              {hasJumpoff && <th style={{ textAlign: 'center', width: 50, fontSize: 10, color: 'var(--sq-yellow)' }}>J/O</th>}
              <th style={{ textAlign: 'center', width: 60 }}>Raw</th>
              {useJpp && <th style={{ textAlign: 'center', width: 70, color: '#64b5f6' }}>JPP</th>}
            </tr>
          </thead>
          <tbody>
            {dt.map(team => {
              const rank = getRank(team.total, dt, useJpp)
              const tiedWith = tieMap.get(team.teamId) ?? []
              const isTied = tiedWith.length > 0
              const totalBusts = team.rounds.slice(0, roundCount).reduce((s, r) => s + r.busts, 0)

              let tbNote: React.ReactNode = null
              if (tiedWith.length === 1) {
                const other = teams.find(t => t.teamId === tiedWith[0])!
                const tbRound = findTbRound(team, other)
                tbNote = tbRound !== null
                  ? <span style={{ fontSize: 9, color: 'var(--sq-yellow)', marginLeft: 6 }}>← R{tbRound + 1} breaks tie</span>
                  : <span style={{ fontSize: 9, color: '#ff7043', marginLeft: 6 }}>← identical · use ▲▼ or jump-off</span>
              } else if (tiedWith.length > 1) {
                tbNote = <span style={{ fontSize: 9, color: 'var(--sq-yellow)', marginLeft: 6 }}>{tiedWith.length + 1}-way tie</span>
              }

              return (
                <tr key={team.teamId} style={{
                  borderBottom: '1px solid rgba(255,255,255,.04)',
                  borderLeft: isTied ? '2px solid rgba(255,171,64,.45)' : undefined,
                  background: isTied ? 'rgba(255,171,64,.03)' : undefined,
                }}>
                  <td className={`${styles.rankCell} ${rank === 1 ? styles.r1 : rank === 2 ? styles.r2 : rank === 3 ? styles.r3 : ''}`} style={{ verticalAlign: 'middle' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0 }}>
                      <span>{rank}{isTied && <sup style={{ color: 'var(--sq-yellow)', fontSize: 7, lineHeight: 0 }}>=</sup>}</span>
                      {isTied && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 1, marginTop: 2 }}>
                          <button
                            onClick={() => adjustTiebreak(team.teamId, -1)}
                            title="Rank higher (break tie)"
                            style={{ fontSize: 8, lineHeight: 1, padding: '1px 3px', background: 'rgba(255,171,64,.15)', border: '1px solid rgba(255,171,64,.3)', borderRadius: 2, color: '#ffab40', cursor: 'pointer' }}
                          >▲</button>
                          <button
                            onClick={() => adjustTiebreak(team.teamId, 1)}
                            title="Rank lower (break tie)"
                            style={{ fontSize: 8, lineHeight: 1, padding: '1px 3px', background: 'rgba(255,171,64,.15)', border: '1px solid rgba(255,171,64,.3)', borderRadius: 2, color: '#ffab40', cursor: 'pointer' }}
                          >▼</button>
                        </div>
                      )}
                    </div>
                  </td>
                  <td style={{ paddingLeft: 12, fontSize: 13, fontWeight: 600, color: 'var(--adm-ink)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap' }}>
                      {team.teamName || <span style={{ color: 'var(--adm-mute)', fontStyle: 'italic', fontWeight: 400 }}>Unnamed</span>}
                      {tbNote}
                    </div>
                    <div style={{ fontSize: 10, color: 'var(--adm-mute)', marginTop: 1 }}>
                      {team.members.map(m => m.name).join(', ')}
                    </div>
                    {isDueling && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3 }}>
                        <select
                          value={dzData[team.teamId] ?? ''}
                          onChange={e => setTeamDz(team.teamId, e.target.value as 'Perris' | 'Elsinore')}
                          onClick={e => e.stopPropagation()}
                          style={{ fontSize: 10, background: 'var(--adm-bg)', color: dzData[team.teamId] ? 'var(--adm-ink)' : 'var(--adm-mute)', border: '1px solid var(--adm-border)', borderRadius: 3, padding: '1px 4px', cursor: 'pointer' }}
                        >
                          <option value="">— start DZ —</option>
                          <option value="Perris">Perris</option>
                          <option value="Elsinore">Elsinore</option>
                        </select>
                        {!(jumpData[team.teamId]?.length) && (
                          <span style={{ fontSize: 10, color: '#ff7043', fontWeight: 600 }}>⚠ no jump #</span>
                        )}
                      </div>
                    )}
                  </td>

                  {Array.from({ length: roundCount }, (_, i) => {
                    const entry = team.rounds[i] ?? { pts: 0, busts: 0 }
                    const isEditing = editCell?.tid === team.teamId && editCell?.ri === i
                    const isWeather = statuses[i] === 'weather'
                    const hasScore = hasEntry(entry)
                    return (
                      <td key={i} style={{ padding: '3px 2px', textAlign: 'center' }}>
                        {isEditing ? (
                          <input autoFocus type="text" value={editVal}
                            className={styles.scoreInput} style={{ width: 46 }} placeholder="6/2"
                            onChange={e => setEditVal(e.target.value)}
                            onKeyDown={e => onKey(e, team.teamId, i)}
                            onBlur={commit}
                          />
                        ) : (
                          <div onClick={() => !isWeather && startEdit(team.teamId, i)}
                            style={{
                              minHeight: 26, display: 'flex', alignItems: 'center', justifyContent: 'center',
                              borderRadius: 4, cursor: isWeather ? 'default' : 'pointer', fontSize: 12,
                              color: isWeather ? 'var(--adm-mute)' : entry.busts > 0 ? 'var(--sq-yellow)' : hasScore ? 'var(--adm-ink)' : 'rgba(255,255,255,.15)',
                              opacity: isWeather ? 0.35 : 1,
                            }}>
                            {isWeather && !hasScore ? '☁' : fmtScore(entry)}
                          </div>
                        )}
                      </td>
                    )
                  })}

                  {hasJumpoff && (() => {
                    const e = team.rounds[roundCount] ?? { pts: 0, busts: 0 }
                    const isEditing = editCell?.tid === team.teamId && editCell?.ri === roundCount
                    return (
                      <td style={{ padding: '3px 2px', textAlign: 'center' }}>
                        {isEditing ? (
                          <input autoFocus type="text" value={editVal}
                            className={styles.scoreInput} style={{ width: 46 }}
                            onChange={ev => setEditVal(ev.target.value)}
                            onKeyDown={ev => onKey(ev, team.teamId, roundCount)}
                            onBlur={commit}
                          />
                        ) : (
                          <div onClick={() => startEdit(team.teamId, roundCount)}
                            style={{ minHeight: 26, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 4, cursor: 'pointer', fontSize: 12, color: hasEntry(e) ? 'var(--sq-yellow)' : 'rgba(255,255,255,.15)', fontWeight: hasEntry(e) ? 700 : 400 }}>
                            {fmtScore(e)}
                          </div>
                        )}
                      </td>
                    )
                  })()}

                  {/* Raw total */}
                  <td className={styles.totalCell}>
                    <span style={{ fontWeight: 700 }}>{team.total}</span>
                    {totalBusts > 0 && <sup style={{ fontSize: 8, color: 'var(--sq-yellow)', marginLeft: 2 }}>({totalBusts}b)</sup>}
                  </td>

                  {/* JPP — only for dueling */}
                  {useJpp && (
                    <td style={{ textAlign: 'center', padding: '3px 6px' }}>
                      {team.jpp != null
                        ? <span style={{ fontWeight: 700, fontSize: 13, color: '#64b5f6' }}>{team.jpp.toFixed(1)}</span>
                        : <span style={{ color: 'rgba(255,255,255,.2)', fontSize: 11 }}>—</span>
                      }
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    )
  }

  // ── Render ───────────────────────────────────────────────────────────────────

  // Clears the scores, keeps the teams. It used to re-seed from EVENT_RESULTS,
  // which for every real event is an empty list — so one click next to "Save
  // Scores" silently emptied the whole grid with no undo. Teams come back with
  // ⟳ Teams if they're ever genuinely wanted gone.
  const resetTeams = () => {
    if (!confirm('Clear every score entered on this tab? Teams stay.')) return
    setTeams(prev => prev.map(t => ({ ...t, rounds: t.rounds.map(() => ({ pts: 0, busts: 0 })) })))
    setStatuses(Array(MAX_ROUNDS).fill('ok'))
    setSaved(false)
  }

  return (
    <div>
      {/* ── Toolbar ── */}
      <div className={styles.toolbar} style={{ flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ fontSize: 11, color: 'var(--adm-mute)', letterSpacing: '.05em', textTransform: 'uppercase' }}>Rounds</span>
            <button className={styles.adminBtn} style={{ padding: '3px 9px', fontSize: 13, lineHeight: 1 }}
              onClick={() => setRoundCount(c => { const n = Math.max(1, c - 1); localStorage.setItem(`sq-rounds-${instanceId}`, String(n)); return n })}>−</button>
            <span style={{ fontFamily: 'Bungee', fontStyle: 'italic', minWidth: 22, textAlign: 'center', fontSize: 14 }}>{roundCount}</span>
            <button className={styles.adminBtn} style={{ padding: '3px 9px', fontSize: 13, lineHeight: 1 }}
              onClick={() => setRoundCount(c => { const n = Math.min(MAX_ROUNDS - 1, c + 1); localStorage.setItem(`sq-rounds-${instanceId}`, String(n)); return n })}>+</button>
          </div>
          <button className={`${styles.adminBtn} ${hasJumpoff ? styles.primary : ''}`}
            onClick={() => setHasJumpoff(j => !j)} style={{ fontSize: 11 }}>
            {hasJumpoff ? '✓ Jump-off' : '+ Jump-off'}
          </button>
          <button className={styles.adminBtn} onClick={() => setPhotoMode(m => !m)} style={{ fontSize: 11 }}>
            📷 {photoMode ? 'Hide Photo' : 'Photo Entry'}
          </button>
          <button className={styles.adminBtn} onClick={() => setShowRules(r => !r)} style={{ fontSize: 11 }}>
            ? Tie Rules
          </button>
          {isDueling && (
            <button className={styles.adminBtn} onClick={copyCheckinLink} style={{ fontSize: 11 }}>
              {linkCopied ? '✓ Copied' : '📱 Check-in link'}
            </button>
          )}
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
          {!saved && <span style={{ fontSize: 12, color: 'var(--sq-yellow)' }}>● Unsaved</span>}
          <button className={styles.adminBtn} onClick={pullFromTeaming} style={{ fontSize: 11 }}
            title="Re-read teams, names and divisions from the Teaming tab. Scores already entered are kept (matched by team).">
            ⟳ Teams
          </button>
          <button className={styles.adminBtn} onClick={resetTeams} title="Clear entered scores; teams stay">Clear scores</button>
          <button
            className={`${styles.adminBtn} ${styles.primary}`}
            onClick={() => { saveScores(instanceId, { teams, statuses, hasJumpoff }); setSaved(true) }}
            title="Scores also save automatically as you type"
          >
            {saved ? '✓ Saved' : 'Save Scores'}
          </button>
          <button
            className={`${styles.adminBtn} ${styles.primary}`}
            onClick={publishResults}
            style={{ background: published ? 'var(--sq-signal)' : '#2e7d32', borderColor: 'transparent' }}
            title="Write results to the public leaderboard"
          >
            {published ? '✓ Published' : '🏆 Publish Results'}
          </button>
        </div>
      </div>

      {seedNote && (
        <div style={{ background: 'rgba(100,181,246,.07)', border: '1px solid rgba(100,181,246,.25)', borderRadius: 8, padding: '8px 12px', marginBottom: 12, fontSize: 12, color: 'var(--adm-ink)', display: 'flex', gap: 10, alignItems: 'center' }}>
          <span style={{ flex: 1 }}>{seedNote}</span>
          <button className={styles.adminBtn} style={{ fontSize: 11 }} onClick={() => setSeedNote(null)}>Dismiss</button>
        </div>
      )}

      {/* ── Check-in status panel (Dueling only) ── */}
      {isDueling && (
        <div style={{ background: 'rgba(100,181,246,.06)', border: '1px solid rgba(100,181,246,.2)', borderRadius: 8, padding: '10px 14px', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, color: '#64b5f6', fontWeight: 700, letterSpacing: '.04em' }}>JUMP # CHECK-IN</span>
          <span style={{ fontSize: 12, color: 'var(--adm-mute)' }}>
            {Object.keys(jumpData).length}/{teams.length} teams submitted
          </span>
          <button className={styles.adminBtn} onClick={refreshJumps} style={{ fontSize: 11, marginLeft: 'auto' }}>↻ Refresh</button>
          <span style={{ fontSize: 11, color: 'var(--adm-mute)', userSelect: 'all' }}>{checkinUrl}</span>
        </div>
      )}

      {/* ── Tiebreaker rules ── */}
      {showRules && (
        <div style={{ background: 'rgba(255,255,255,.03)', border: '1px solid var(--adm-border)', borderRadius: 8, padding: '12px 16px', marginBottom: 12, fontSize: 12, color: 'var(--adm-mute)', lineHeight: 1.8 }}>
          <div style={{ fontFamily: 'Bungee', fontStyle: 'italic', color: 'var(--adm-ink)', fontSize: 13, marginBottom: 6 }}>Tiebreaker Order</div>
          <ol style={{ paddingLeft: 18 }}>
            <li>One jump-off round (click <em>+ Jump-off</em> to add the column)</li>
            <li>Highest single-round score looking backward round by round (R10 → R1)</li>
            <li>Fastest time to last scored point on previous jumps</li>
            <li>Judge decision</li>
          </ol>
          <div style={{ marginTop: 8, borderTop: '1px solid var(--adm-border)', paddingTop: 8, fontSize: 11 }}>
            <span style={{ color: '#64b5f6' }}>☁ Weather-incomplete</span> rounds are excluded from the total.{' '}
            <span style={{ color: '#ffab40' }}>? Choice-incomplete</span> rounds count — mark as Weather to exclude.
            <br />Click any round header to cycle: OK → Weather ☁ → Choice ? → OK
          </div>
        </div>
      )}

      {/* ── Photo entry ── */}
      {photoMode && (
        <div style={{ background: 'var(--adm-card)', border: '1px solid var(--adm-border)', borderRadius: 8, padding: 20, marginBottom: 16 }}>
          <div style={{ fontFamily: 'Bungee', fontSize: 13, marginBottom: 8, color: 'var(--adm-ink)' }}>📷 Whiteboard Photo Entry</div>
          <p style={{ fontSize: 12, color: 'var(--adm-mute)', marginBottom: 12 }}>
            Take a photo of the judge's whiteboard. AI will read the scores and populate the grid below.
          </p>
          <div style={{ border: '2px dashed var(--adm-border)', borderRadius: 8, padding: '32px 20px', textAlign: 'center', cursor: 'pointer', color: 'var(--adm-mute)' }}
            onClick={() => fileRef.current?.click()}>
            {photoProcessing
              ? <div style={{ color: 'var(--sq-yellow)' }}>✦ Reading whiteboard scores...</div>
              : photoUploaded
                ? <div style={{ color: 'var(--sq-signal)' }}>✓ Photo processed — scores updated below. Review and save.</div>
                : <><div style={{ fontSize: 24, marginBottom: 8 }}>📸</div><div>Click to upload or take a photo</div><div style={{ fontSize: 11, marginTop: 4 }}>Supports JPG, PNG, HEIC</div></>
            }
          </div>
          <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }}
            onChange={e => { if (e.target.files?.length) { setPhotoUploaded(true); setPhotoProcessing(true); setTimeout(() => setPhotoProcessing(false), 2000) } }} />
        </div>
      )}

      <p style={{ fontSize: 11, color: 'var(--adm-mute)', marginBottom: 14 }}>
        Click a score to edit. Type{' '}
        <code style={{ background: 'rgba(255,255,255,.08)', padding: '1px 4px', borderRadius: 3 }}>6</code>{' '}
        for 6 pts or{' '}
        <code style={{ background: 'rgba(255,255,255,.08)', padding: '1px 4px', borderRadius: 3 }}>6/2</code>{' '}
        for 6 pts + 2 busts (displayed as 6(2)). Tab advances cells. Click a round header to flag as weather ☁ or choice ?.
        {isDueling && <> The team table ranks by score; the individual points-per-jump comp (each jumper's team score ÷ their own jumps) is below.</>}
      </p>

      {/* ── Dueling DZs — team table (ranked by score) ── */}
      {isDueling && (() => {
        const dt = teams
          .map(t => ({ ...t, total: effectiveTotal(t) }))
          .sort(compareTeamsForRank)
        return (
          <div style={{ marginBottom: 28 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 2px', borderBottom: '2px solid var(--adm-border)', marginBottom: 1 }}>
              <span style={{ fontFamily: 'Bungee', fontStyle: 'italic', fontSize: 15, color: 'var(--adm-ink)', letterSpacing: '.04em' }}>Open</span>
              <span style={{ fontSize: 11, color: 'var(--adm-mute)' }}>{dt.length} team{dt.length !== 1 ? 's' : ''} · ranked by score</span>
            </div>
            {renderScoreTable(dt, false)}
          </div>
        )
      })()}

      {/* ── Dueling DZs — individual jumps-per-point side comp (top 6 win) ── */}
      {isDueling && (() => {
        const standings = individualJppStandings()
        const submitted = Object.keys(jumpData).length
        return (
          <div style={{ marginBottom: 28 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 2px', borderBottom: '2px solid var(--adm-border)', marginBottom: 1 }}>
              <span style={{ fontFamily: 'Bungee', fontStyle: 'italic', fontSize: 15, color: '#64b5f6', letterSpacing: '.04em' }}>Individual · Points-Per-Jump</span>
              <span style={{ fontSize: 11, color: 'var(--adm-mute)' }}>top 6 win · {standings.length} jumper{standings.length !== 1 ? 's' : ''}</span>
            </div>
            {standings.length === 0 ? (
              <div style={{ padding: '16px 4px', fontSize: 12, color: 'var(--adm-mute)' }}>
                {submitted === 0
                  ? 'No jump numbers yet — once teams are checked in and have a team score, JPP ranks here.'
                  : 'Waiting on team scores — enter round scores above and the ranking fills in.'}
              </div>
            ) : (
              <div className={styles.scoreGridWrap}>
                <table className={styles.scoreGrid}>
                  <thead>
                    <tr>
                      <th style={{ textAlign: 'left', width: 36 }}>#</th>
                      <th style={{ textAlign: 'left', minWidth: 150 }}>Jumper</th>
                      <th style={{ textAlign: 'left', minWidth: 120 }}>Team</th>
                      <th style={{ textAlign: 'center', width: 70 }}>Team pts</th>
                      <th style={{ textAlign: 'center', width: 70 }}>Jumps</th>
                      <th style={{ textAlign: 'center', width: 80, color: '#64b5f6' }}>Pts/Jump</th>
                    </tr>
                  </thead>
                  <tbody>
                    {standings.map(s => {
                      const win = s.rank <= 6
                      return (
                        <tr key={`${s.name}-${s.teamName}`} style={{
                          borderBottom: '1px solid rgba(255,255,255,.04)',
                          borderLeft: win ? '2px solid rgba(100,181,246,.55)' : undefined,
                          background: win ? 'rgba(100,181,246,.05)' : undefined,
                        }}>
                          <td className={`${styles.rankCell} ${s.rank === 1 ? styles.r1 : s.rank === 2 ? styles.r2 : s.rank === 3 ? styles.r3 : ''}`} style={{ verticalAlign: 'middle' }}>{s.rank}</td>
                          <td style={{ paddingLeft: 12, fontSize: 13, fontWeight: 600, color: 'var(--adm-ink)' }}>{s.name}</td>
                          <td style={{ fontSize: 12, color: 'var(--adm-mute)' }}>{s.teamName}</td>
                          <td style={{ textAlign: 'center', fontSize: 13 }}>{s.teamScore}</td>
                          <td style={{ textAlign: 'center', fontSize: 13 }}>{s.jumps.toLocaleString()}</td>
                          <td style={{ textAlign: 'center', fontWeight: 700, fontSize: 14, color: '#64b5f6' }}>{s.jpp.toFixed(3)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p style={{ fontSize: 11, color: 'var(--adm-mute)', marginTop: 8 }}>
              Points/Jump = team score ÷ the jumper's own total jump number (higher = better). Top 6 jumpers win. Videographers excluded.
            </p>
          </div>
        )
      })()}

      {/* ── SCSL / other events — per-division tables ── */}
      {!isDueling && SCORE_DIVS.map(div => {
        const dt = teams
          .filter(t => t.division === div)
          .map(t => ({ ...t, total: effectiveTotal(t) }))
          .sort(compareTeamsForRank)
        if (!dt.length) return null

        return (
          <div key={div} style={{ marginBottom: 28 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 2px', borderBottom: '2px solid var(--adm-border)', marginBottom: 1 }}>
              <span style={{ fontFamily: 'Bungee', fontStyle: 'italic', fontSize: 15, color: 'var(--adm-ink)', letterSpacing: '.04em' }}>{div}</span>
              <span style={{ fontSize: 11, color: 'var(--adm-mute)' }}>{dt.length} team{dt.length !== 1 ? 's' : ''}</span>
            </div>
            {renderScoreTable(dt, false)}
          </div>
        )
      })}

      <p style={{ fontSize: 11, color: 'var(--adm-mute)', marginTop: 4 }}>
        Totals recalculate live. Click Save Scores to publish results.
      </p>
    </div>
  )
}
