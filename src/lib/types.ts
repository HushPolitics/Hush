/**
 * Ballot party designations as they actually appear on filings. "NPA" (no
 * party affiliation) and "Other" are real Florida designations carried
 * straight through from the candidate record -- collapsing either into "I"
 * would misstate how the candidate filed.
 */
export type Party = "D" | "R" | "I" | "NPA" | "Other";
export type Level = "Local" | "State" | "Federal";
/**
 * Promise state, expressed as progress rather than judgment.
 *
 * Each label states an observable fact about the record instead of
 * characterising intent the way "broken promise" does. "No movement" is the
 * honest floor: it says nothing has happened, without implying the official is
 * still pursuing something they have in fact voted against.
 *
 * The internal shorthand for the tallies stays `kept` / `broken` /
 * `broken_count` across the codebase — those are field names, not something a
 * voter ever reads.
 */
export type PromiseStatus = "Delivered" | "In progress" | "No movement";
export type Verdict = "Supported" | "Needs Context" | "Unsupported" | "Inconclusive";
export type StanceTag = "Aligned" | "Partial" | "Opposed" | "No record";

/**
 * A politician's stance on an issue, as shown in the Compare grid:
 * [tag, short blurb, sourceUrl?]. `sourceUrl` is a placeholder for a future
 * deep link to the exact passage the stance was sourced from — no seed data
 * populates it yet, so the UI treats a missing sourceUrl as "not yet
 * linkable" rather than inventing a destination.
 */
export type StanceCell = [StanceTag, string, string?];

export interface PolicyPosition {
  issue: string;
  stance: string;
}

export interface PromiseRecord {
  id: string;
  text: string;
  status: PromiseStatus;
  /**
   * 0-100. Drawn as a bar in the ledger; `status` is the label under it.
   * Always 100 for Delivered and 0 for No movement — the database enforces
   * this with a check constraint so the bar and the label cannot disagree.
   */
  progress: number;
  /** Human-readable resolution date, or "Ongoing". */
  date: string;
  sources: string[];
}

export interface TermScore {
  label: string;
  score: number;
}

export interface TimelineEvent {
  date: string;
  label: string;
  /** Dot colour: ink for the pledge, navy for progress, tan for slippage, rust for failure. */
  dot: string;
}

/**
 * A dated change to a politician's HUSH Score, with the reason attached --
 * per the app IA restructure brief's amendment, the score is never shown
 * comparing two candidates at once (see CompareView/GuideView: no score row,
 * no score column). The only two places it's allowed to appear are the
 * politician's own page and here, as a single politician's own change event
 * in the Feed. Optional per politician, same "illustrative, not universal"
 * convention as `timeline`/`terms`/`career` below -- most politicians have
 * no recorded change yet, which is a normal state, not a gap to fill.
 */
export interface ScoreChangeEvent {
  date: string;
  from: number;
  to: number;
  reason: string;
}

export interface CareerEntry {
  year: string;
  what: string;
  detail: string;
}

export interface Politician {
  id: string;
  name: string;
  office: string;
  district: string;
  /** Two-letter state of the seat held or sought (e.g. "FL"), when the district carries one. */
  stateCode?: string;
  level: Level;
  party: Party;
  /** First year in this office, when the record carries one. */
  since?: number;
  /**
   * HUSH Score, 0-100, and its promise tallies.
   *
   * Optional, and absent rather than zero for everyone today. Deciding whether
   * a promise was kept is a judgment call that needs a human reviewer, and
   * Hush does not have one yet, so there is no score to report. A zero would
   * render as "this politician scored zero", which is a claim about a real
   * person that nobody has established. Views must branch on `undefined` and
   * say the score is not available rather than drawing an empty meter.
   */
  trust?: number;
  kept?: number;
  prog?: number;
  broken?: number;
  bio: string;
  /** Official portrait, when the source carries one. */
  portraitUrl?: string;
  /** The office's own .gov site. */
  officialSiteUrl?: string;
  campaignSiteUrl?: string;
  wikipediaUrl?: string;
  /** Bioguide ID -- the stable congressional identifier. */
  bioguideId?: string;
  /**
   * True when this person is running for an office rather than holding one.
   *
   * The distinction is load-bearing and must never be dropped in the UI. A
   * candidate record carries the office they are seeking in `office`, which
   * reads identically to an officeholder's. Rendering the two the same way
   * tells a reader that someone running for County Commission already sits on
   * it. `politician_offices` is the source of truth for actually holding a
   * seat, and a candidate has no row in it.
   */
  isCandidate?: boolean;
  tags: string[];
  policies: PolicyPosition[];
  promises: PromiseRecord[];
  terms: TermScore[];
  timeline: TimelineEvent[];
  career: CareerEntry[];
  /** Dated HUSH Score changes with their reason -- see ScoreChangeEvent. */
  scoreEvents?: ScoreChangeEvent[];
  /**
   * FEC candidate ID (e.g. "H8FL04123") -- the bridge between this seed
   * politician and a row in Supabase's `politicians` table, which is what
   * `funding_filings`/`funding_contributors` actually key off (see
   * `getFundingSummary` in repo.ts). Only populated for politicians this
   * phase covers; absent means "no funding data for this politician," which
   * is a normal, expected state, not a gap -- most seed politicians never
   * filed with the FEC (state/local offices aren't federally regulated) and
   * some federal ones simply haven't been matched yet.
   */
  fecCandidateId?: string;
}

export interface FactCheck {
  id: string;
  verdict: Verdict;
  politicianId: string;
  topic: string;
  date: string;
  claim: string;
  finding: string;
  sources: string[];
}

export interface RaceCandidate {
  politicianId: string;
  name: string;
  party: Party;
  /**
   * Where this candidacy stands in the filing record -- "Qualified",
   * "Unopposed", "Elected", "Runoff". Present so the UI can say that a seat
   * was already settled in the primary rather than implying every name listed
   * is still being contested. Absent when the source carries no status.
   */
  status?: string;
  /**
   * A sourced note about the candidate's party, for races where the ballot
   * itself carries no party (school board, judicial). Worded as what the source
   * says ("Registered Republican", "Endorsed by the Pinellas County
   * Republican Party") and always carries the link it came from. Absent when
   * nothing has been confirmed, which is the common case.
   */
  affiliation?: { label: string; sourceUrl: string; sourceName?: string };
}

export interface Race {
  id: string;
  title: string;
  meta: string;
  candidates: RaceCandidate[];
  /**
   * The district whose voters elect this seat. This is what makes a race
   * matchable to a person: without it every race looks equally relevant to
   * everyone, which is the state the app was in before addresses existed.
   * Optional because a race whose office has no district attached (a data
   * gap) must still render rather than disappearing.
   */
  districtId?: string;
  districtName?: string;
  /** Local, State or Federal, for grouping and for explaining scope. */
  level?: Level;
  /**
   * The district's kind ("us_house", "fl_senate", "county_commission",
   * "state", ...) and the state it sits in.
   *
   * Both exist for one reason: statewide seats cannot be matched by
   * point-in-polygon. A US Senate or Governor race belongs to a "state"
   * district that has no boundary loaded and never will need one, because
   * every voter in the state votes in it. Filtering purely on resolved
   * district ids would therefore hide a voter's own Senate race, which is a
   * far worse failure than showing one race too many.
   */
  districtKind?: string;
  districtStateCode?: string;
  /**
   * True when every voter in the parent jurisdiction votes in this seat even
   * though it carries a district number -- Pinellas's at-large commission and
   * school board seats, for instance. The UI needs this to say "you vote in
   * this because it is countywide" rather than implying a district match.
   */
  isAtLarge?: boolean;
}

export interface BallotItem {
  race: string;
  candidates: string;
  level: Level;
  state: "Reviewed" | "Needs review" | "No match yet";
  politicianId: string;
}

/**
 * Where a HUSH Guide issue position was sourced from, ranked by the priority
 * a researcher should prefer them in: a candidate's own campaign site first,
 * down through official social media last. The UI surfaces this ranking as
 * plain labels — it is not scored or weighted into anything.
 */
export type GuideSourceType =
  | "Campaign site"
  | "Official government site"
  | "Official platform document"
  | "Official press release"
  | "Official social media"
  | "Candidate questionnaire"
  | "News report"
  // A short neutral summary written by HUSH. when a candidate has no quotable source on an issue.
  | "Summary";

/**
 * A single candidate's sourced position on a single issue, for HUSH Guide's
 * election comparison page. This is the same shape `StanceCell` sketched out
 * for the Compare grid (a short blurb plus an optional `sourceUrl`), extended
 * with the title/type/date fields HUSH Guide's source block needs — an
 * excerpt without a name, type, and freshness for its source isn't enough to
 * evaluate. `date` is optional because not every source is dated (e.g. an
 * evergreen platform page); when absent, the UI omits the date rather than
 * guessing one. There is deliberately no `align`/score field here — HUSH
 * Guide shows what a candidate said, not how well they scored.
 */
export interface IssuePosition {
  /** Short excerpt/quote of the candidate's position — not a full reproduction. */
  excerpt: string;
  sourceTitle: string;
  sourceType: GuideSourceType;
  sourceUrl: string;
  /** Publication or last-updated date, if the source carries one. */
  date?: string;
  /**
   * What kind of evidence this is. Absent means "not yet classified": the UI
   * then behaves exactly as it did before this field existed.
   */
  evidenceKind?: EvidenceKind;
  /** Bill number as the legislature shows it (SB25-003, S.2416), when known. */
  billId?: string;
  /** How the member voted, for `floor_vote` rows only. */
  voteDirection?: VoteDirection;
}

/** own_words = a statement by the candidate; the bill kinds are records, not quotes. */
export type EvidenceKind = "own_words" | "sponsored_bill" | "floor_vote" | "summary";
export type VoteDirection = "yea" | "nay" | "absent" | "excused" | "not_voting";

/**
 * A candidate's recorded stance toward one Stance Check statement — their
 * own vote or stated position on the specific claim, not how well it
 * matches the signed-in user. "Neutral" covers a genuinely mixed or
 * conditional record, not a missing one; a candidate with nothing sourced
 * simply has no key in `STANCE_POSITIONS` for that issue, same convention
 * `GUIDE_POSITIONS` already uses, and Stance Check's UI renders that gap as
 * "No record" rather than guessing.
 */
export type StanceCheckAnswer = "Agree" | "Neutral" | "Disagree";

/**
 * Same shape and sourcing rigor as `IssuePosition` — this only exists as a
 * separate type because it carries `stance`, which `IssuePosition`
 * deliberately does not: HUSH Guide shows what a candidate said with no
 * judgment attached, while Stance Check exists specifically to say whether
 * that record agrees or disagrees with the statement. There is still no
 * score here — `stance` is a per-question fact, not something rolled up
 * across questions.
 */
export interface StanceCheckPosition {
  stance: StanceCheckAnswer;
  /** Short excerpt/quote grounding the stance — not a full reproduction. */
  excerpt: string;
  sourceTitle: string;
  sourceType: GuideSourceType;
  sourceUrl: string;
  /** Publication or last-updated date, if the source carries one. */
  date?: string;
}

/** One answer choice on the Issue Finder — see ISSUE_FINDER_BANK. */
export type IssueFinderAnswer = "Not important" | "Somewhat important" | "Important" | "Very important";

/**
 * How many of each issue's 8 Issue Finder sub-questions a sitting asks —
 * see lib/issue-finder.ts's FINDER_DEPTHS for the label/count/total each
 * maps to.
 */
export type IssueFinderDepth = "quick" | "standard" | "thorough";

/**
 * A piece of legislation shown in HUSH Guide's "Bills Being Considered"
 * section. `explanation`/`yesMeans`/`noMeans` are HUSH's own paraphrase, not
 * the bill's official language — the UI must keep that visually distinct
 * (see BillCard) and never blend the two. `explainerTooComplex` is the
 * honesty valve for a bill HUSH can't confidently simplify yet: when true,
 * the UI shows that admission instead of `explanation`/`yesMeans`/`noMeans`
 * (all left undefined for such a bill) rather than guessing at a summary it
 * can't stand behind. `voteStage` says what kind of vote this is (e.g.
 * "Final passage vote", "Committee vote", "Procedural vote (cloture
 * motion)") so a procedural vote is never read as final passage — `yesMeans`
 * and `noMeans` must describe that vote's actual consequence, not a generic
 * "the opposite of yes."
 */
export interface Bill {
  id: string;
  /** Official bill number, e.g. "H.R. 2145", "Florida SB 214". */
  number: string;
  /** Official title. */
  title: string;
  /** What the voter is looking at. Absent means an ordinary bill; "amendment" is a constitutional amendment on the ballot. */
  kind?: "bill" | "amendment";
  /** Legislative body considering it, e.g. "U.S. House of Representatives". */
  chamber: string;
  level: Level;
  /** Short official-ish description shown on the tile front, if available. */
  description?: string;
  /** Upcoming vote date, if scheduled. */
  voteDate?: string;
  voteStage?: string;
  explainerTooComplex?: boolean;
  /** "What does this bill do?" — HUSH's plain-English paraphrase. */
  explanation?: string;
  /** "A YES vote would:" bullets — the actual consequence of that vote. */
  yesMeans?: string[];
  /** "A NO vote would:" bullets — not just the inverse of `yesMeans`. */
  noMeans?: string[];
  /**
   * "What it could mean for you" -- one row per kind of voter (homeowner,
   * renter, farmer...), each saying what a YES and what a NO would do to that
   * person in practice. Where a figure depends on the voter's own situation
   * (home value, local tax rate) the line says so rather than inventing one.
   */
  impact?: { who: string; yes: string; no: string }[];
  /** Where the `impact` figures and claims come from, linked on the card. */
  impactSources?: { name: string; url: string }[];
  sourceName: string;
  sourceUrl: string;
  dateAccessed: string;
  /** Date the source was last updated, if the source carries one. */
  dateUpdated?: string;
  /**
   * Which of `TOPIC_POOL`'s issues this bill is about, for the Feed's "My
   * issues" scope -- same convention `Politician.tags` uses. Optional
   * because a bill the Feed hasn't categorized yet simply matches no issue
   * scope rather than guessing one.
   */
  issues?: string[];
}

/**
 * A politician's recorded vote on a specific bill -- the Feed's Votes
 * category. Kept as an external per-politician map (see repo.ts's
 * `listVotes`) rather than nested on `Politician`, the same convention
 * `guidePositions`/`stancePositions` already use for sourced records that
 * don't belong on the core profile shape.
 */
export interface VoteRecord {
  id: string;
  date: string;
  billNumber: string;
  billTitle: string;
  chamber: string;
  vote: "Yes" | "No" | "Present" | "Did not vote";
  /** HUSH's own plain-English note on what the vote did -- not the bill's official language. */
  note: string;
  sourceName: string;
  sourceUrl: string;
}

/**
 * A jurisdiction-wide election administration update -- a registration
 * deadline, a new early-voting site, a mail-ballot milestone. Unlike every
 * other Feed event type this isn't about any one candidate, so it carries
 * no `politicianId` -- the Feed shows it regardless of which politician the
 * reader is scoped to.
 */
export interface ElectionUpdate {
  id: string;
  date: string;
  headline: string;
  detail: string;
  sourceName: string;
  sourceUrl: string;
}

/** A news article referencing one politician -- the Feed's Articles category. */
export interface ArticleRecord {
  id: string;
  politicianId: string;
  date: string;
  headline: string;
  dek: string;
  sourceName: string;
  sourceUrl: string;
}

/**
 * One committee/PAC contribution named in a funding filing. Individuals are
 * never represented here -- see FundingFiling.individualContributionsTotal
 * and the header comment on 0006_campaign_funding.sql for why.
 */
export interface FundingContributor {
  committeeName: string;
  amount: number;
  contributorType: "pac" | "party_committee" | "other_committee";
}

/** One FEC filing period for a single politician. */
export interface FundingFiling {
  id: string;
  periodLabel: string;
  coverageStart: string | null;
  coverageEnd: string | null;
  totalRaised: number | null;
  totalSpent: number | null;
  cashOnHand: number | null;
  /** Aggregate only -- no individual donor is ever named. */
  individualContributionsTotal: number | null;
  filedAt: string | null;
  sourceUrl: string;
  contributors: FundingContributor[];
}

/**
 * A politician's full funding picture, as `getFundingSummary` resolves it.
 * `null` (not an empty object) is the "not applicable" case -- no
 * `fecCandidateId` on record, so there's nothing to have synced. An empty
 * `filings` array with a non-null summary is the distinct "matched, but
 * nothing synced yet" case -- the UI must tell these two apart (see
 * FundingSection's four states).
 */
export interface FundingSummary {
  fecCandidateId: string;
  filings: FundingFiling[];
  /**
   * The latest `updated_at` across this politician's filings, or `null` when
   * `filings` is empty. Read off the filing rows themselves rather than
   * `funding_sync_runs` -- that table is operational (service-role only, no
   * public RLS policy) and carries per-run error detail that has no business
   * reaching a rendering component.
   */
  lastSyncedAt: string | null;
}
