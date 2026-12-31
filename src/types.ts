export type EventStatus = 'draft' | 'open' | 'closed' | 'complete' | 'upcoming' | 'season-finale'

export type Division = 'AAA' | 'AA' | 'A' | 'Open' | 'Rookie' | '2-way' | '8-way'

export type EventSlug =
  | 'scsl'
  | 'poker-run'
  | 'dueling-dzs'
  | 'crazy8s'
  | 'ghost-nationals'
  | 'fury-classic-8way'
  | 'awards'

export type ScoringType = 'rounds' | 'poker' | 'crazy8s' | 'none'

export interface Jumper {
  id: string
  name: string
  uspaNumber?: string
}

export interface TeamMember {
  id: string
  name: string
  uspaNumber?: string
  isSoft?: boolean       // said they're coming but hasn't registered yet
  isAlternate?: boolean  // takes turns in a slot (overfull team)
  isVideo?: boolean      // video person role
}

export interface EventType {
  slug: EventSlug
  name: string
  shortName: string
  description: string
  longDescription: string
  format: string
  logo: string
  badgeClass: string
  color: string
}

export type RegistrationMethod = 'fury' | 'manual'

export interface EventTypeSettings {
  typeSlug: EventSlug
  defaultTeamSize: number
  minTeamSize: number
  hasVideoSlot: boolean
  scoringType: ScoringType
  registrationMethod: RegistrationMethod  // fury = via Fury Reg; manual = names entered by hand
  hasDivisions: boolean
}

export interface EventInstance {
  id: string
  typeSlug: EventSlug
  name: string
  date: string
  dropzone: string
  status: EventStatus
  divisions: Division[]
  registrationCount: number
  approvedCount: number
  revenue?: number
  waitlistCount?: number
  pendingBalance?: number
  furyEventId?: string
  furyRegistrationUrl?: string
  registrationLabel?: string      // custom button label; defaults to 'Sign Up'
  registrationDeadline?: string   // ISO date, e.g. '2026-08-08'
  shortTagline?: string           // 6–10 words for card/schedule views
  oneLiner?: string               // 1–2 sentences for meta and detail pages
  contactEmail?: string           // for manual-registration events
  lookingForTeamCount?: number
  teamsNotFullCount?: number
}

export type OfferingType = 'jumper' | 'video' | 'captain'

export interface TeamRegistration {
  id: string
  eventId: string
  division: Division
  teamName: string
  offeringType?: OfferingType   // role they registered as in Fury (default: jumper)
  members: TeamMember[]
  fullName?: string       // legal first+last name (chip shows a preferred name/nickname; this is for the hover tooltip)
  email?: string          // registrant contact email (from Fury) — powers "copy emails" in Teaming
  teammateNote?: string   // free-text "who's on your team" from registration form
  // 'cancelled' = they pulled out in Fury Reg after signing up. Distinct from
  // 'denied' (an admin rejected them) because it needs a different reaction:
  // a cancelled person is usually still sitting on a built team and has to be
  // replaced before the meet.
  status: 'pending' | 'approved' | 'waitlist' | 'denied' | 'cancelled' | 'unmatched'
  paymentStatus: 'unpaid' | 'partial' | 'paid'
  balance: number
  submittedAt: string
  teamAssignmentId?: string
}

export interface TeamAssignment {
  id: string
  eventId: string
  division?: Division
  teamName?: string
  memberIds: string[]          // TeamRegistration ids
  videoPersonId?: string       // TeamRegistration id (synthetic for a free-text video name)
  videoMemberId?: string       // set when the video person is one of the team's own members
  alternateIds?: string[]      // TeamRegistration ids
  isConfirmed: boolean
  confirmedAt?: string
  confirmationEmailSentAt?: string
  // Denormalized from the teaming doc's load break points so print surfaces can
  // group teams into loads without recomputing the breaks themselves.
  loadNumber?: number
  loadTime?: string
  // Expected-but-unregistered names (TeamGroup.pendingSlots). They have no
  // registration to look up, and they're exactly who the check-in sheet needs
  // to chase, so they ride along by name.
  pendingNames?: string[]
}

// A team being built in the admin Teaming tab. Persisted per event instance
// in the Firestore `teaming` collection — see hooks/useTeamingDoc.ts.
export interface TeamGroup {
  id: string
  customName: string   // empty = use auto name
  division?: Division  // picked day-of, not during registration
  memberIds: string[]
  pendingSlots: string[]   // names of people expected but not yet registered
  videoName: string        // '' = unset
  videoTbd: boolean
  videoMemberId?: string   // set when the team's video person is one of its members (drives the 📷 toggle); videoName is kept in sync for printables
  isAiSuggested?: boolean  // true = created by the AI Suggest button
  // Load planning. Teams fly in the order they appear in `groups`; a team with
  // startsLoad begins a new load, so loads are defined by break points rather
  // than a fixed teams-per-load number (planes differ, and weather splits them).
  // The first team always starts load 1 whether or not the flag is set.
  startsLoad?: boolean
  loadTime?: string        // free-text takeoff time ('7:20 AM') for the load this team starts
}

// Firestore doc shape for `teaming/{instanceId}`.
export interface TeamingDoc {
  groups: TeamGroup[]
  pool: string[]           // registration ids not yet on a team
  // regId → display name, denormalized at save time so the public check-in
  // and print pages can render teams without the auth-gated Fury API.
  memberNames: Record<string, string>
  // regId → full legal name. Display names are preferred names ("Tickle",
  // "Chuck", "Splatt"), which are right for building teams but wrong for
  // published results: the season individual standings join people by name, so
  // a nickname at one event and a legal name at another splits one jumper into
  // two. Kept alongside rather than replacing memberNames so the Teaming tab
  // still shows the name everyone actually uses.
  memberLegalNames?: Record<string, string>
  updatedAt: string
}

export interface ScoreEntry {
  teamId: string
  roundNumber: number
  score: number
}

export interface TeamResult {
  rank: number
  teamId: string
  teamName: string
  members: Jumper[]
  division: Division
  roundScores: number[]
  roundBusts?: number[]   // parallel array: busts[i] reduces raw points to net; total = sum(roundScores)
  total: number
}

export interface LeaderboardEntry {
  rank: number
  teamId: string
  teamName: string
  members: Jumper[]
  division: Division
  totalPoints: number
  eventsAttended: string[]
  bestFinishRank?: number
  bestFinishEvent?: string
}

export interface SeasonKPIs {
  totalRevenue: number
  registrations: number
  uniqueJumpers: number
  eventsRun: number
  eventsTotal: number
  pendingBalance: number
}

export interface ApprovalQueueItem {
  id: string
  eventId: string
  eventName: string
  eventTypeSlug: EventSlug
  teamName: string
  members: string[]
  division: Division
  submittedAt: string
}

export interface PendingRefund {
  id: string
  teamName: string
  eventName: string
  amount: number
  reason: string
}

// ── Season Setup ──────────────────────────────────────────────────────────────

export interface SeasonEventConfig {
  eventTypeSlug: EventSlug
  instanceId?: string           // links to EventInstance once created
  tentativeDate?: string        // ISO date
  dropzone?: string
  furyEventId?: string
  furyRegistrationUrl?: string
  registrationOpenDate?: string
  registrationCloseDate?: string
  notes?: string
}

export interface Season {
  id: string
  name: string
  year: number
  isActive: boolean
  events: SeasonEventConfig[]
}

// ── Leaderboard publishing ─────────────────────────────────────────────────────

export interface PublishedTeamResult {
  rank: number
  teamId: string
  teamName: string
  members: { id: string; name: string }[]
  division: Division
  rawScore: number
  jpp?: number | null
  rankingPoints: number
  // Raw per-round grid, indices 0..roundCount-1 (+ jumpoff at index roundCount
  // when hasJumpoff). Powers the public round-by-round table AND lets the
  // admin Scores tab rebuild its grid after publish — before this the grid
  // lived only in one browser's localStorage. Absent on docs published
  // before 2026-08-18.
  roundScores?: number[]
  roundBusts?: number[]
}

// A row in the Dueling DZs individual "jumps per point" side competition:
// a jumper's own jump number against the points their team scored. Ranked
// across every competing jumper (videographers excluded), top 6 win. Frozen
// into the published doc at Publish time so the public page can show it without
// the auth-gated jump numbers.
export interface IndividualJppStanding {
  rank: number
  name: string
  teamName: string
  teamScore: number   // points the jumper's team scored
  jumps: number       // the jumper's own total jump number
  jpp: number          // teamScore / jumps (higher = better)
}

export interface PublishedEventResult {
  instanceId: string
  eventName: string
  date: string
  teams: PublishedTeamResult[]
  // Round metadata matching the teams' roundScores arrays (see above).
  roundCount?: number
  roundStatuses?: ('ok' | 'weather' | 'choice')[]
  hasJumpoff?: boolean
  // Dueling DZs only: the individual jumps-per-point standings (see type above).
  individualJpp?: IndividualJppStanding[]
}

export interface IndividualStanding {
  rank: number
  jumperId: string
  name: string
  division: Division
  eventScores: {
    instanceId: string
    eventName: string
    points: number
    teamName: string
  }[]
  droppedEventId?: string
  totalPoints: number
}

export interface GalaAward {
  id: string
  category: string
  winner: string
  notes?: string
  isPublished: boolean
}

// ── Email scheduling ───────────────────────────────────────────────────────────

export type EmailScheduleStatus = 'draft' | 'test-sent' | 'approved' | 'scheduled' | 'sent' | 'failed'

export interface ScheduledEmail {
  id: string
  templateId: string
  templateName: string
  subject: string
  scope: string
  eventId?: string
  scheduledFor: string        // ISO datetime
  status: EmailScheduleStatus
  testSentAt?: string
  approvedAt?: string
  sentAt?: string
  recipientCount?: number
}
