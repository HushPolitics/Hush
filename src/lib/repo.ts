/**
 * Data access layer.
 *
 * Every view reads through these functions, never from a dataset module
 * directly. That seam used to sit in front of `seed-data.ts`; it now sits in
 * front of Supabase, and the views did not change shape when it moved.
 *
 * Two rules govern this file:
 *
 *   1. Everything returned here is a record, or it is empty. There is no
 *      fallback dataset any more. When Supabase is unreachable or a table has
 *      not been populated yet, these functions return nothing -- never an
 *      illustrative stand-in. A voter guide that invents a plausible answer is
 *      worse than one that admits it has none, so "no data yet" is a
 *      first-class result the views are expected to render honestly.
 *
 *   2. Anything Hush wrote itself (the issue taxonomy, the Issue Finder
 *      question bank, the Stance Check statements, the election calendar)
 *      lives in `app-content.ts` and is served synchronously from there. It is
 *      product content, not a claim about a politician, so it does not belong
 *      behind a database query.
 *
 * What is real today: members of Congress, the offices and districts they
 * hold, Florida races and the candidates who filed for them, and Florida
 * legislative bills. What is not populated yet, and therefore comes back
 * empty: roll call votes, fact checks, sourced issue positions, the Compare
 * stance grid, campaign finance, and the feed. Each one has a `// EMPTY:`
 * note below saying what has to land before it returns anything.
 */
import {
  TOPIC_POOL,
  ISSUE_FINDER_BANK,
  STANCE_STATEMENTS,
  STANCE_WHY_MATTERS,
} from "./app-content";
import type {
  Politician,
  FactCheck,
  Race,
  RaceCandidate,
  GuideSourceType,
  EvidenceKind,
  IssuePosition,
  StanceCell,
  StanceCheckPosition,
  Bill,
  VoteRecord,
  ElectionUpdate,
  ArticleRecord,
  FundingSummary,
  FundingFiling,
  FundingContributor,
  Level,
  Party,
  VoteDirection,
} from "./types";
import { createPublicClient } from "./supabase/server";

export const hasSupabase = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
);

// ---------------------------------------------------------------------------
// Row shapes + mappers
// ---------------------------------------------------------------------------

/**
 * `politicians` joined through `politician_offices` to the office and district
 * it belongs to. PostgREST returns an embedded one-to-many as an array even
 * when the relationship is effectively one-to-one, so every embed below is
 * unwrapped with `first()` rather than read as an object.
 */
const POLITICIAN_SELECT = `
  slug, full_name, display_name, party, bio, portrait_url, official_site_url,
  campaign_site_url, wikipedia_url, bioguide_id, fec_candidate_id, in_office_since,
  politician_offices(
    offices( title, level, districts( name, state_code ) )
  ),
  candidacies(
    status, withdrew,
    races( offices( title, level, districts( name, state_code ) ) )
  )
`;

/**
 * PostgREST caps every response at 1000 rows, silently. A table that grows past
 * that limit loses rows from the end of whatever order the query uses -- no
 * error, just missing data (races after "S", older candidate positions, the
 * tail of the politician directory). Anything that can exceed 1000 rows reads
 * through this, which pages with `range` until a short page comes back. The
 * query needs a total order (end with a unique column) so pages never overlap.
 */
async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[] | null> {
  const PAGE = 1000;
  const all: T[] = [];
  for (let from = 0; ; from += PAGE) {
    let res = await page(from, from + PAGE - 1);
    // A database statement timeout is usually a brief spike, so try once more.
    if (res.error || !res.data) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      res = await page(from, from + PAGE - 1);
    }
    // Throw rather than return nothing: pages here are cached and rebuilt in
    // the background, and a rebuild that fails keeps serving the last good copy,
    // whereas an empty result would be cached as if the data were really gone.
    if (res.error || !res.data) throw new Error("Supabase read failed in fetchAllRows");
    all.push(...res.data);
    if (res.data.length < PAGE) return all;
  }
}

function first<T>(v: T[] | T | null | undefined): T | null {
  if (Array.isArray(v)) return v[0] ?? null;
  return v ?? null;
}

/**
 * Normalises whatever the database holds into the app's `Party` union.
 * Florida's candidate filings carry "NPA" (no party affiliation) and a catch-all
 * "Other"; both are real ballot designations and are passed through rather than
 * flattened into "I", which would misstate them.
 */
function toParty(v: unknown): Party {
  const s = String(v ?? "").toUpperCase();
  if (s === "D" || s === "R" || s === "I" || s === "NPA") return s as Party;
  return "Other";
}

function toLevel(v: unknown): Level {
  const s = String(v ?? "");
  return s === "Local" || s === "State" || s === "Federal" ? s : "Federal";
}

/**
 * Candidacy statuses that mean the person is not on the November ballot.
 * Shared by the race builder (who appears in a race) and the politician
 * directory (whether someone is still "running for" anything), so the two
 * can never disagree about a candidate who lost their primary.
 */
const DECIDED_AGAINST = new Set([
  "defeated",
  "withdrawn",
  "withdrew",
  "did not qualify",
  "removed",
  "transferred",
]);

function isStillRunning(c: { withdrew?: boolean | null; status?: string | null }): boolean {
  return !c.withdrew && !DECIDED_AGAINST.has(String(c.status ?? "").toLowerCase());
}

interface PoliticianRow {
  slug: string;
  full_name: string;
  display_name: string | null;
  party: string | null;
  bio: string | null;
  portrait_url: string | null;
  official_site_url: string | null;
  campaign_site_url: string | null;
  wikipedia_url: string | null;
  bioguide_id: string | null;
  fec_candidate_id: string | null;
  in_office_since: number | null;
  politician_offices?: { offices?: unknown }[] | null;
  candidacies?: { status?: string | null; withdrew?: boolean | null; races?: unknown }[] | null;
}

function runningCandidacies(row: PoliticianRow) {
  return (row.candidacies ?? []).filter(isStillRunning);
}

function toPolitician(row: PoliticianRow): Politician {
  // An officeholder's seat comes from politician_offices. A candidate has no
  // row there -- on purpose, since that table asserts a term served -- so the
  // office they are *seeking* is read from their candidacy instead. Which of
  // the two produced this office decides `isCandidate`, and the UI must say
  // "running for" rather than showing it like a held seat.
  const heldOffice = first(row.politician_offices)?.offices as
    | { title?: string; level?: string; districts?: unknown }
    | null
    | undefined;

  const soughtOffice = heldOffice
    ? null
    : ((first(first(runningCandidacies(row))?.races) as { offices?: unknown } | null)?.offices as
        | { title?: string; level?: string; districts?: unknown }
        | null
        | undefined);

  const office = heldOffice ?? soughtOffice;
  const district = first(office?.districts) as { name?: string; state_code?: string } | null;

  return {
    id: row.slug,
    name: row.display_name ?? row.full_name,
    office: office?.title ?? "",
    district: district?.name ?? "",
    stateCode: district?.state_code?.trim().toUpperCase() || undefined,
    level: toLevel(office?.level),
    party: toParty(row.party),
    bio: row.bio ?? "",
    portraitUrl: row.portrait_url ?? undefined,
    officialSiteUrl: row.official_site_url ?? undefined,
    campaignSiteUrl: row.campaign_site_url ?? undefined,
    wikipediaUrl: row.wikipedia_url ?? undefined,
    bioguideId: row.bioguide_id ?? undefined,
    fecCandidateId: row.fec_candidate_id ?? undefined,
    since: row.in_office_since ?? undefined,
    isCandidate: !heldOffice,
    // The HUSH Score and the promise ledger are deliberately absent, not zero.
    // Scoring whether someone kept a promise takes a human reviewer making a
    // judgment call, and Hush has no reviewer yet -- so there is no score to
    // report and `trust`/`kept`/`prog`/`broken` stay undefined. A zero here
    // would read as "this politician scored zero," which is a claim nobody has
    // earned the right to make. The views check for undefined and say so.
    tags: [],
    policies: [],
    promises: [],
    terms: [],
    timeline: [],
    career: [],
  };
}

// ---------------------------------------------------------------------------
// Politicians
// ---------------------------------------------------------------------------

export async function listPoliticians(): Promise<Politician[]> {
  const supabase = createPublicClient();
  if (!supabase) return [];

  const data = await fetchAllRows((from, to) =>
    supabase
      .from("politicians")
      .select(POLITICIAN_SELECT)
      .eq("is_active", true)
      .order("full_name")
      .order("slug")
      .range(from, to),
  );

  if (!data) return [];
  // The directory lists people who hold a seat or are still on the ballot.
  // Someone who lost their primary, withdrew or never qualified has neither,
  // and showing them as "running for" a race they are out of is wrong.
  return (data as unknown as PoliticianRow[])
    .filter((r) => (r.politician_offices?.length ?? 0) > 0 || runningCandidacies(r).length > 0)
    .map(toPolitician);
}

/**
 * One politician by slug, or `null` when there is no such row.
 *
 * The old seed-backed version fell back to the first politician in the list
 * when an id did not match, which turned a bad URL into a confident page about
 * the wrong person. Callers now get `null` and are expected to `notFound()`.
 */
export async function getPolitician(id: string): Promise<Politician | null> {
  const supabase = createPublicClient();
  if (!supabase) return null;

  const { data, error } = await supabase
    .from("politicians")
    .select(POLITICIAN_SELECT)
    .eq("slug", id)
    .maybeSingle();

  if (error || !data) return null;
  return toPolitician(data as unknown as PoliticianRow);
}

export async function politicianExists(id: string): Promise<boolean> {
  const supabase = createPublicClient();
  if (!supabase) return false;

  const { data } = await supabase.from("politicians").select("slug").eq("slug", id).maybeSingle();
  return Boolean(data);
}

// ---------------------------------------------------------------------------
// Races and candidates
// ---------------------------------------------------------------------------

const RACE_SELECT = `
  id, title, seats_to_fill, is_nonpartisan,
  offices( title, level, districts( id, name, kind, state_code, is_at_large, jurisdictions( name ) ) ),
  candidacies( id, display_name, party, is_incumbent, ballot_order, withdrew, status, politician_id, affiliation_label, affiliation_source_url, affiliation_source_name )
`;

interface RaceRow {
  id: string;
  title: string | null;
  seats_to_fill: number | null;
  is_nonpartisan: boolean | null;
  offices?: unknown;
  candidacies?: {
    id: string;
    display_name: string;
    party: string | null;
    is_incumbent: boolean | null;
    ballot_order: number | null;
    withdrew: boolean | null;
    status: string | null;
    politician_id: string | null;
    affiliation_label: string | null;
    affiliation_source_url: string | null;
    affiliation_source_name: string | null;
  }[] | null;
}

function toRace(row: RaceRow, slugById: Map<string, string>): Race {
  const office = first(row.offices) as
    | { title?: string; level?: string; districts?: unknown }
    | null;
  const district = first(office?.districts) as
    | {
        id?: string;
        name?: string;
        kind?: string;
        state_code?: string;
        is_at_large?: boolean;
        jurisdictions?: unknown;
      }
    | null;
  const jurisdiction = first(district?.jurisdictions) as { name?: string } | null;

  // Prefer jurisdiction + office over the stored `title`. The stored one was
  // assembled from a county slug during ingestion, so it reads "Santarosa
  // County" and "Miamidade County"; `jurisdictions.name` carries the properly
  // spelled "Santa Rosa County" / "Miami-Dade County".
  const title =
    jurisdiction?.name && office?.title
      ? `${jurisdiction.name} — ${office.title}`
      : (row.title ?? office?.title ?? "Race");

  // Who is actually on the ballot being shown.
  //
  // Filing records keep every candidate who ever entered the race, with a
  // status saying how far they got. Florida's August primary has already
  // happened, so a county race can carry someone who was defeated there and
  // someone who won outright. Listing them all implies a contest that is over.
  // "Defeated" and withdrawals come out; "Elected" and "Unopposed" stay,
  // because that person does hold the seat and a reader looking up the race
  // should see who won it.
  const running = (row.candidacies ?? []).filter(isStillRunning);

  const candidates: RaceCandidate[] = running
    .slice()
    .sort(
      (a, b) =>
        (a.ballot_order ?? 9999) - (b.ballot_order ?? 9999) ||
        a.display_name.localeCompare(b.display_name),
    )
    .map((c) => ({
      // A filed candidate usually has no `politicians` row -- the 539 members
      // of Congress are loaded, nobody running for county commission is. The
      // views link a candidate's name only when its id is in their `knownIds`
      // set, so a prefixed candidacy id is deliberately one that never
      // matches: it keys the list uniquely and renders as plain text instead
      // of a link to a profile page that does not exist.
      politicianId: c.politician_id ? (slugById.get(c.politician_id) ?? `candidacy:${c.id}`) : `candidacy:${c.id}`,
      name: c.display_name,
      party: toParty(c.party),
      status: c.status ?? undefined,
      // Shown only when there is both a label and the link it came from.
      affiliation:
        c.affiliation_label && c.affiliation_source_url
          ? {
              label: c.affiliation_label,
              sourceUrl: c.affiliation_source_url,
              sourceName: c.affiliation_source_name ?? undefined,
            }
          : undefined,
    }));

  const level = toLevel(office?.level);
  const seats = row.seats_to_fill ?? 1;
  const meta = [
    level,
    jurisdiction?.name ?? district?.name,
    `${candidates.length} ${candidates.length === 1 ? "candidate" : "candidates"}`,
    seats > 1 ? `${seats} seats` : null,
    row.is_nonpartisan ? "Nonpartisan" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    id: row.id,
    title,
    meta,
    candidates,
    districtId: district?.id,
    districtName: district?.name,
    level,
    districtKind: district?.kind,
    districtStateCode: district?.state_code?.trim() || undefined,
    isAtLarge: district?.is_at_large ?? false,
  };
}

/**
 * Slug lookup for the handful of candidacies that are matched to a loaded
 * politician. Skipped entirely when none are, which is the case today.
 */
async function politicianSlugsByUuid(
  supabase: NonNullable<ReturnType<typeof createPublicClient>>,
  ids: string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();

  // Chunked so a long id list never overflows the request URL.
  const out = new Map<string, string>();
  for (let i = 0; i < unique.length; i += 100) {
    const { data } = await supabase.from("politicians").select("id, slug").in("id", unique.slice(i, i + 100));
    for (const r of data ?? []) out.set(r.id as string, r.slug as string);
  }
  return out;
}

export async function listRaces(): Promise<Race[]> {
  const supabase = createPublicClient();
  if (!supabase) return [];

  const data = await fetchAllRows((from, to) =>
    supabase.from("races").select(RACE_SELECT).order("title").order("id").range(from, to),
  );
  if (!data) return [];

  const rows = data as unknown as RaceRow[];
  const linked = rows.flatMap((r) => (r.candidacies ?? []).map((c) => c.politician_id)).filter(Boolean) as string[];
  const slugById = await politicianSlugsByUuid(supabase, linked);

  return rows.map((r) => toRace(r, slugById));
}

export async function getRace(id: string): Promise<Race | undefined> {
  const supabase = createPublicClient();
  if (!supabase) return undefined;

  const { data, error } = await supabase.from("races").select(RACE_SELECT).eq("id", id).maybeSingle();
  if (error || !data) return undefined;

  const row = data as unknown as RaceRow;
  const linked = (row.candidacies ?? []).map((c) => c.politician_id).filter(Boolean) as string[];
  const slugById = await politicianSlugsByUuid(supabase, linked);

  return toRace(row, slugById);
}

/** Which of these politician slugs have a profile page (so a candidate name can link to it). */
export async function existingPoliticianSlugs(slugs: string[]): Promise<string[]> {
  const supabase = createPublicClient();
  const unique = [...new Set(slugs.filter(Boolean))];
  if (!supabase || unique.length === 0) return [];

  const { data } = await supabase.from("politicians").select("slug").in("slug", unique);
  return (data ?? []).map((r) => r.slug as string);
}

export async function raceExists(id: string): Promise<boolean> {
  const supabase = createPublicClient();
  if (!supabase) return false;

  const { data } = await supabase.from("races").select("id").eq("id", id).maybeSingle();
  return Boolean(data);
}

// ---------------------------------------------------------------------------
// Bills
// ---------------------------------------------------------------------------

interface BillRow {
  id: string;
  number: string;
  title: string;
  chamber: string | null;
  session_label: string | null;
  plain_summary: string | null;
  status: string | null;
  introduced_on: string | null;
  source_url: string | null;
  retrieved_at: string | null;
}

const CHAMBER_LABEL: Record<string, string> = {
  house: "Florida House of Representatives",
  senate: "Florida Senate",
};

/**
 * Statuses that mean a bill actually moved. LegiScan marks everything that
 * died in committee or on the calendar as "Failed", and a bill still sitting
 * at "Introduced" when the session ends is dead too, so neither is listed.
 * Revisit this (and add "Introduced") once a new session is under way.
 */
const LIVE_BILL_STATUSES = ["Engrossed", "Passed", "Vetoed"];

/** Safety cap only -- the live set is a few hundred bills, not thousands. */
const BILL_LIMIT = 300;

/**
 * Florida bills that cleared at least one chamber (see LIVE_BILL_STATUSES),
 * newest first.
 *
 * `plain_summary` is the legislature's own official summary as carried by
 * LegiScan, so it maps to `description` (the tile's "short official-ish
 * description"), never to `explanation`, which the Bill type reserves for
 * Hush's own plain-English paraphrase. Hush has not written those paraphrases,
 * so every bill sets `explainerTooComplex` -- the type's built-in honesty
 * valve -- and the card shows that admission instead of a "what a YES vote
 * means" that nobody wrote.
 */
export async function listBills(): Promise<Bill[]> {
  const supabase = createPublicClient();
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("bills")
    .select("id, number, title, chamber, session_label, plain_summary, status, introduced_on, source_url, retrieved_at")
    .in("status", LIVE_BILL_STATUSES)
    .order("introduced_on", { ascending: false, nullsFirst: false })
    .order("number")
    .limit(BILL_LIMIT);

  if (error || !data) return [];

  return (data as BillRow[]).map((b) => ({
    id: b.id,
    number: b.number,
    title: b.title,
    chamber: CHAMBER_LABEL[String(b.chamber ?? "").toLowerCase()] ?? (b.session_label ?? "Florida Legislature"),
    level: "State" as Level,
    description: b.plain_summary ?? undefined,
    voteStage: b.status ?? undefined,
    // No Hush-written explainer exists for any bill yet -- see the doc comment.
    explainerTooComplex: true,
    sourceName: "LegiScan",
    sourceUrl: b.source_url ?? "https://legiscan.com/FL",
    dateAccessed: (b.retrieved_at ?? "").slice(0, 10),
  }));
}

/**
 * Statewide constitutional amendments on the Nov 3, 2026 Florida ballot.
 *
 * Hand-written stopgap. The ballot-measures section needs these, and the
 * `bills` table holds none of them (no joint resolutions were ever loaded).
 * The LegiScan joint-resolution sync (/api/ingest?job=legiscan) is meant to
 * replace this once its output is verified; delete this list then.
 *
 * Titles are the official ballot titles. Everything else is Hush's own
 * plain-English paraphrase, which the card says is not the official language,
 * and `sourceUrl` points at the Department of State's official booklet so the
 * voter can read the real text. Amendment 3's ballot language was challenged
 * in court in 2026; re-check the official text before relying on the summary.
 */
const BALLOT_SOURCE_URL =
  "https://files.floridados.gov/media/711369/eng-2026-booklet-constitutional-amendpub-updated-20260903.pdf";

export function ballotMeasures(): Bill[] {
  const common = {
    kind: "amendment" as const,
    chamber: "Florida Legislature",
    level: "State" as Level,
    voteDate: "November 3, 2026",
    voteStage: "Needs 60% of voters to pass",
    sourceName: "Florida Department of State",
    sourceUrl: BALLOT_SOURCE_URL,
    dateAccessed: "2026-10-27",
  };

  return [
    {
      ...common,
      id: "fl-2026-amendment-1",
      number: "Amendment 1",
      title: "Budget Stabilization Fund",
      description: "Lets Florida's rainy-day fund grow larger and requires yearly deposits.",
      explanation:
        "Florida keeps an emergency savings account, the Budget Stabilization Fund, often called the rainy-day fund. This amendment would let it hold more and require the Legislature to keep adding to it.",
      yesMeans: [
        "Raise the fund's cap from 10% to 25% of the state's general revenue (today's cap is roughly $5 billion).",
        "Require the Legislature to deposit $750 million a year, or less if that is enough to reach the cap.",
        "Let lawmakers skip a year's deposit if money was already taken out that year, or by a two-thirds vote once every five years for a critical need costing more than $750 million.",
      ],
      noMeans: [
        "Keep the fund's cap at 10% of general revenue (roughly $5 billion today).",
        "Not add the new requirement to deposit $750 million a year, and leave the fund's other rules as they are today.",
      ],
      impact: [
        {
          who: "Your taxes",
          yes: "No tax rate or bill changes directly. The state would be required to set aside up to $750 million a year in the fund, money that would then not be available for other spending or tax cuts that year.",
          no: "No tax rate or bill changes either. The Legislature keeps deciding year to year how much surplus to save and how much to spend.",
        },
        {
          who: "State services you rely on (schools, health care, roads, storm recovery)",
          yes: "Supporters say a cushion of up to 25% of general revenue helps the state weather storms and downturns without raising taxes. Opponents say the yearly deposits would tie up money that could fund schools, health care and housing now.",
          no: "The fund stays capped at 10% (about $5 billion today). Opponents of the amendment say the fund is already full and extra surplus is better spent on tax cuts; the state would have a smaller cushion in a major disaster or downturn.",
        },
        {
          who: "Future state budgets",
          yes: "The new deposit rules would be written into the Constitution, so changing them later would take another amendment approved by voters.",
          no: "Today's rules stay in place. The amendment adds no new limits on how future Legislatures budget.",
        },
      ],
      impactSources: [
        { name: "News4Jax, Oct. 27", url: "https://www.news4jax.com/vote-2026/2026/10/27/floridas-3-statewide-amendments-heres-what-your-yes-or-no-vote-would-do/" },
        { name: "WLRN, Oct. 15", url: "https://www.wlrn.org/government-politics/2026-10-15/what-florida-voters-need-to-know-about-amendments-1-and-2" },
      ],
    },
    {
      ...common,
      id: "fl-2026-amendment-2",
      number: "Amendment 2",
      title: "Exemption of Tangible Personal Property on Agricultural Land from Taxation",
      description: "Exempts some farm equipment from property taxes.",
      explanation:
        "Farmers pay local property tax on equipment such as tractors and harvesting machines. This amendment would exempt certain equipment used for farming or agritourism.",
      yesMeans: [
        "Exempt certain tangible personal property on agricultural land, like tractors and harvesting machines, from property taxes if it is used for agricultural production or agritourism and owned by the person who owns or leases the land. Its owners would no longer pay property tax on it.",
        "Apply first to tax year 2027.",
        "Reduce local property tax revenue by about $31 million a year starting in fiscal year 2027-28, according to a legislative analysis.",
      ],
      noMeans: [
        "Keep taxing that equipment under current property tax rules, so its owners would keep paying property tax on it.",
        "Leave local governments with the roughly $31 million a year a legislative analysis estimated they would otherwise lose starting in fiscal year 2027-28.",
      ],
      impact: [
        {
          who: "If you farm or run an agritourism business",
          yes: "Qualifying equipment you own, such as tractors and harvesters, used on land you own or lease would be exempt from property tax starting in tax year 2027. Your savings depend on what the equipment is worth and your local tax rate.",
          no: "Your equipment stays taxable under today's rules. Businesses, farms included, already get an exemption on the first $25,000 of this kind of property.",
        },
        {
          who: "If you pay local property taxes or use local services",
          yes: "Local governments would collect about $31 million a year less statewide starting in 2027-28, according to a legislative analysis. Property taxes help pay for fire and EMS, sheriffs, roads and parks, and how each government absorbs the loss is a local decision.",
          no: "Local governments keep that revenue. Supporters of the amendment say the exemption lowers farmers' costs and helps farms compete with imports; opponents say relief aimed at small farms would be better targeted.",
        },
      ],
      impactSources: [
        { name: "News4Jax, Oct. 27", url: "https://www.news4jax.com/vote-2026/2026/10/27/floridas-3-statewide-amendments-heres-what-your-yes-or-no-vote-would-do/" },
        { name: "WLRN, Oct. 15", url: "https://www.wlrn.org/government-politics/2026-10-15/what-florida-voters-need-to-know-about-amendments-1-and-2" },
      ],
    },
    {
      ...common,
      id: "fl-2026-amendment-3",
      number: "Amendment 3",
      title: "Increased Homestead Exemption; Lower Cap on Increases in Non-Homestead Property Assessments",
      description: "Raises the homestead exemption and lowers the assessment cap on other property.",
      explanation:
        "This amendment changes how property taxes are figured. It raises the homestead exemption on non-school property taxes for homeowners and slows how fast the taxable value of other property can rise.",
      yesMeans: [
        "Raise the homestead exemption from non-school property taxes to $150,000 in 2027 and $250,000 in 2028, adjusted for inflation after that, which lowers the taxable value of a homestead.",
        "Lower the yearly cap on assessment increases for non-homestead property, such as rental and business property, from 10% to 5%.",
        "Give people who were not Florida residents on Dec. 31, 2026 the current exemption at first, with the larger exemption starting in their fifth year, as far as the U.S. Constitution allows.",
        "Require counties and cities to use property tax money mainly for set purposes such as public safety, education and infrastructure.",
        "Reduce the property tax base and revenue local governments rely on.",
        "Take effect Jan. 1, 2027.",
      ],
      noMeans: [
        "Keep today's homestead exemption and the 10% cap on non-homestead assessment increases, so homeowners would not get the larger exemption and non-homestead owners would not get the lower cap.",
        "Leave local governments with their current property tax base and revenue.",
        "Leave the rules on how local governments spend property tax money as they are.",
      ],
      impact: [
        {
          who: "If you own and live in your home",
          yes: "The first $150,000 of your home's value in 2027, then $250,000 in 2028, would be exempt from non-school property taxes, up from about $50,000 today. School taxes don't change and you would still get a bill. Illustration: on a $400,000 home with a combined non-school rate of 10 mills, going from $50,000 to $250,000 exempt is about $2,000 less a year. Your actual savings depend on your home's value and your local rates, and local governments could respond with cuts, fees or other revenue that offset some of it.",
          no: "Your exemption stays at today's level, about $50,000 on non-school taxes, adjusted for inflation. This amendment changes nothing on your bill.",
        },
        {
          who: "If you rent",
          yes: "You don't get the homestead exemption. Landlords' taxable values could rise more slowly under the 5% cap, but Orange County warns that owners of rental and commercial property could face higher tax burdens that get passed on to tenants as rent. Smaller local budgets could also affect services you use. What happens depends on local decisions.",
          no: "No change to how rental property is assessed or taxed from this amendment.",
        },
        {
          who: "If you own a second home, rental or business property",
          yes: "No new exemption. The yearly cap on how much its taxable value can rise for non-school taxes drops from 10% to 5%, though local tax rates can still change.",
          no: "The 10% yearly cap stays.",
        },
        {
          who: "If you use local services (police, fire, parks, libraries, roads)",
          yes: "Local governments would lose revenue. State estimates reach about $12 billion a year statewide eventually, nearly $5 billion in the first year. Orange County, for example, estimates about $165 million less in 2027 and $275 million in 2028. Property tax money would also be limited to listed uses such as public safety, education and infrastructure. Governments say they would weigh cuts, fees or other revenue. Supporters say the amendment delivers meaningful tax relief and makes homeownership more attainable.",
          no: "Local property tax revenue and spending rules stay as they are, and homeowners don't get the larger exemption.",
        },
        {
          who: "If you are new to Florida",
          yes: "If you weren't a Florida resident on Dec. 31, 2026, you would get today's exemption first and the larger one starting in your fifth year of exemption, as far as the U.S. Constitution allows.",
          no: "Today's rules stay, with no added waiting period for the exemption.",
        },
      ],
      impactSources: [
        { name: "News4Jax, Oct. 27", url: "https://www.news4jax.com/vote-2026/2026/10/27/floridas-3-statewide-amendments-heres-what-your-yes-or-no-vote-would-do/" },
        { name: "Orange County Government", url: "https://www.ocfl.net/OpenGovernment/PropertyTaxAmendment3.aspx" },
      ],
    },
  ];
}

// ---------------------------------------------------------------------------
// App content -- written by Hush, not ingested. Synchronous by design.
// ---------------------------------------------------------------------------

export function topicPool(): string[] {
  return TOPIC_POOL;
}

/** Issue Finder's question bank: issue -> its 8 specific sub-questions. */
export function issueFinderBank(): Record<string, string[]> {
  return ISSUE_FINDER_BANK;
}

/** Stance Check's per-issue statements: issue -> the statement text. */
export function stanceStatements(): Record<string, string> {
  return STANCE_STATEMENTS;
}

/** Stance Check's optional per-issue "why this matters" context. */
export function stanceWhyItMatters(): Record<string, string> {
  return STANCE_WHY_MATTERS;
}

// ---------------------------------------------------------------------------
// Not populated yet
//
// Each of these returns empty and says what has to land first. They are
// functions rather than deleted exports because the views already render an
// empty state for each one, and because the query that fills them is the only
// thing that has to change when the data arrives.
// ---------------------------------------------------------------------------

/** EMPTY: needs roll call ingestion (`votes` is 0 rows). */
export async function listVotes(): Promise<Record<string, VoteRecord[]>> {
  return {};
}

/** EMPTY: needs a human reviewer -- `fact_checks` has no rows and no pipeline. */
export async function listFactChecks(): Promise<FactCheck[]> {
  return [];
}

/** EMPTY: see listFactChecks. */
export async function factChecksFor(_politicianId: string): Promise<FactCheck[]> {
  void _politicianId;
  return [];
}

const GUIDE_SOURCE_TYPES: readonly GuideSourceType[] = [
  "Campaign site",
  "Official government site",
  "Official platform document",
  "Official press release",
  "Official social media",
  "Candidate questionnaire",
  "News report",
  "Summary",
];

const EVIDENCE_KINDS: readonly EvidenceKind[] = ["own_words", "sponsored_bill", "floor_vote", "summary"];
const VOTE_DIRECTIONS: readonly VoteDirection[] = ["yea", "nay", "absent", "excused", "not_voting"];

interface CandidatePositionRow {
  politician_id: string;
  issue: string;
  excerpt: string;
  source_url: string;
  source_title: string | null;
  source_kind: string | null;
  published_on: string | null;
  retrieved_at: string | null;
  evidence_kind: string | null;
  bill_id: string | null;
  vote_direction: string | null;
}

/**
 * Verified candidate positions, keyed politician slug -> issue. Rows only
 * exist if `record_position` confirmed the excerpt appears character for
 * character in the captured page (and RLS only exposes `verified = true`).
 * One position per candidate per issue: the most recently retrieved wins.
 */
export async function guidePositions(
  /** Limit to these politician slugs (a single race page needs only its own candidates). */
  onlySlugs?: string[],
): Promise<Record<string, Record<string, IssuePosition>>> {
  const supabase = createPublicClient();
  if (!supabase) return {};

  let scopedIds: string[] | null = null;
  let scopedSlugById: Map<string, string> | null = null;
  if (onlySlugs) {
    if (onlySlugs.length === 0) return {};
    const { data: pols } = await supabase.from("politicians").select("id, slug").in("slug", onlySlugs);
    scopedSlugById = new Map((pols ?? []).map((p) => [p.id as string, p.slug as string]));
    scopedIds = [...scopedSlugById.keys()];
    if (scopedIds.length === 0) return {};
  }

  const data = await fetchAllRows((from, to) => {
    let q = supabase
      .from("candidate_positions")
      .select("politician_id, issue, excerpt, source_url, source_title, source_kind, published_on, retrieved_at, evidence_kind, bill_id, vote_direction")
      .eq("verified", true);
    if (scopedIds) q = q.in("politician_id", scopedIds);
    return q.order("retrieved_at", { ascending: false }).order("id").range(from, to);
  });

  if (!data) return {};

  // The app addresses a politician by slug (Politician.id is the slug), while
  // candidate_positions stores the uuid. Key the result by slug so lookups
  // from the profile, Guide and Stance Check pages actually match.
  const rows = data as unknown as CandidatePositionRow[];
  const slugById = scopedSlugById ?? (await politicianSlugsByUuid(supabase, rows.map((r) => r.politician_id)));

  const out: Record<string, Record<string, IssuePosition>> = {};
  for (const row of rows) {
    const slug = slugById.get(row.politician_id);
    if (!slug) continue;
    const byIssue = (out[slug] ??= {});
    if (byIssue[row.issue]) continue; // rows are newest-first
    const kind = GUIDE_SOURCE_TYPES.find((t) => t === row.source_kind);
    if (!kind) continue; // never mislabel a source we can't classify
    const evidenceKind = EVIDENCE_KINDS.find((k) => k === row.evidence_kind);
    const voteDirection = VOTE_DIRECTIONS.find((d) => d === row.vote_direction);
    byIssue[row.issue] = {
      excerpt: row.excerpt,
      sourceTitle: row.source_title ?? row.source_url,
      sourceType: kind,
      sourceUrl: row.source_url,
      ...(row.published_on ? { date: row.published_on } : {}),
      ...(evidenceKind ? { evidenceKind } : {}),
      ...(row.bill_id ? { billId: row.bill_id } : {}),
      ...(voteDirection ? { voteDirection } : {}),
    };
  }
  return out;
}

/** EMPTY: the Compare stance grid is derived from sourced positions. */
export async function stanceGrid(): Promise<Record<string, Record<string, StanceCell>>> {
  return {};
}

interface StancePositionRow {
  politician_id: string;
  issue: string;
  stance: string;
  excerpt: string;
  source_url: string;
  source_title: string | null;
  source_kind: string | null;
  published_on: string | null;
}

/**
 * Stance Check answers, keyed politician slug -> issue. Each row is a
 * candidate's own verified quote that directly answers the Stance Check
 * statement (classified Agree / Neutral / Disagree); where no quote directly
 * addresses a statement there is no row and the page shows "No record".
 */
export async function stancePositions(): Promise<Record<string, Record<string, StanceCheckPosition>>> {
  const supabase = createPublicClient();
  if (!supabase) return {};

  const data = await fetchAllRows((from, to) =>
    supabase
      .from("stance_check_positions")
      .select("politician_id, issue, stance, excerpt, source_url, source_title, source_kind, published_on")
      .eq("verified", true)
      .order("id")
      .range(from, to),
  );
  if (!data) return {};

  const rows = data as unknown as StancePositionRow[];
  const slugById = await politicianSlugsByUuid(supabase, rows.map((r) => r.politician_id));

  const out: Record<string, Record<string, StanceCheckPosition>> = {};
  for (const row of rows) {
    const slug = slugById.get(row.politician_id);
    if (!slug) continue;
    const kind = GUIDE_SOURCE_TYPES.find((t) => t === row.source_kind);
    if (!kind) continue; // never mislabel a source we can't classify
    if (row.stance !== "Agree" && row.stance !== "Neutral" && row.stance !== "Disagree") continue;
    (out[slug] ??= {})[row.issue] = {
      stance: row.stance,
      excerpt: row.excerpt,
      sourceTitle: row.source_title ?? row.source_url,
      sourceType: kind,
      sourceUrl: row.source_url,
      ...(row.published_on ? { date: row.published_on } : {}),
    };
  }
  return out;
}

/** EMPTY: needs the feed pipeline (`feed_items` is 0 rows). */
export async function listElectionUpdates(): Promise<ElectionUpdate[]> {
  return [];
}

/** EMPTY: see listElectionUpdates. */
export async function listArticles(): Promise<ArticleRecord[]> {
  return [];
}

// ---------------------------------------------------------------------------
// Funding
// ---------------------------------------------------------------------------

/**
 * PostgREST serializes Postgres `numeric` as a JSON string, not a number, to
 * avoid float precision loss -- every money column here is `numeric`, so every
 * read of one needs this before it is usable. `null`/`undefined` pass through.
 */
function toNum(v: unknown): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * A politician's campaign funding picture, or `null` when there is nothing to
 * show -- either they have no `fecCandidateId` (never filed with the FEC) or
 * Supabase is not configured. A non-null result with an empty `filings` array
 * is the distinct "matched, nothing synced yet" state; callers must tell these
 * apart rather than treating both as "no data."
 */
export async function getFundingSummary(politicianId: string): Promise<FundingSummary | null> {
  const politician = await getPolitician(politicianId);
  if (!politician?.fecCandidateId) return null;
  if (!hasSupabase) return null;

  const supabase = createPublicClient();
  if (!supabase) return null;

  const { data: row } = await supabase
    .from("politicians")
    .select("id")
    .eq("fec_candidate_id", politician.fecCandidateId)
    .maybeSingle();

  if (!row) return { fecCandidateId: politician.fecCandidateId, filings: [], lastSyncedAt: null };

  const { data: filingRows } = await supabase
    .from("funding_filings")
    .select(
      "id, period_label, coverage_start, coverage_end, total_raised, total_spent, cash_on_hand, individual_contributions_total, filed_at, source_url, updated_at, funding_contributors(committee_name, amount, contributor_type)",
    )
    .eq("politician_id", row.id)
    .order("coverage_end", { ascending: false });

  const filings: FundingFiling[] = (filingRows ?? []).map((f) => ({
    id: f.id as string,
    periodLabel: f.period_label as string,
    coverageStart: f.coverage_start as string | null,
    coverageEnd: f.coverage_end as string | null,
    totalRaised: toNum(f.total_raised),
    totalSpent: toNum(f.total_spent),
    cashOnHand: toNum(f.cash_on_hand),
    individualContributionsTotal: toNum(f.individual_contributions_total),
    filedAt: f.filed_at as string | null,
    sourceUrl: f.source_url as string,
    contributors: ((f.funding_contributors ?? []) as unknown as {
      committee_name: string;
      amount: unknown;
      contributor_type: FundingContributor["contributorType"];
    }[]).map((c) => ({
      committeeName: c.committee_name,
      amount: toNum(c.amount) ?? 0,
      contributorType: c.contributor_type,
    })),
  }));

  const lastSyncedAt = filingRows?.length
    ? (filingRows.map((f) => f.updated_at as string).sort().at(-1) ?? null)
    : null;

  return { fecCandidateId: politician.fecCandidateId, filings, lastSyncedAt };
}
