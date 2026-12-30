"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { C, GUIDE_SOURCE_KIND, PARTY_LABEL, STATUS_STYLE, cond, positionNotice, positionPresentation, progressColor, trustBand } from "@/lib/theme";
import { usePrefs } from "@/lib/prefs";
import { promiseSplit } from "@/lib/scoring";
import { useRegisterSectionNav } from "@/lib/sectionNav";
import { isCustomCompareEligible } from "@/lib/compare";
import { confirmedNoPositionDate, formatCheckedDate } from "@/lib/position-gaps";
import { FEC_CANDIDATES_URL, FL_DOE_FINANCE_URL, filingRegime, type FilingRegime } from "@/lib/funding";
import type { FactCheck, FundingSummary, IssuePosition, Politician, PromiseStatus, StanceCell } from "@/lib/types";
import { Card, Chip, EmptyState, GhostButton, InkButton, Kicker, Pill, PositionNotice, SourceAttribution } from "@/components/ui";
import { HushScoreInfoIcon } from "@/components/HushScoreInfo";
import { openFeedback } from "@/components/BetaFeedback";
import { FactCheckCard, VerdictKey } from "./FactCheckView";

const LEDGER_FILTERS: (PromiseStatus | "All")[] = ["All", "Delivered", "In progress", "No movement"];
const LEDGER_GRID = "1fr 168px 96px 132px";

/**
 * The canonical politician page — five sections in a fixed order (per the
 * app IA restructure brief, phase 2), plus two supplementary sections kept
 * from the old standalone `/politician/[id]/trust` page rather than dropped:
 *
 *   1. Header (identity rail, left)
 *   2. The score, with its breakdown
 *   3. Promise ledger (every tracked promise — this used to live on its own
 *      page at /politician/[id]/trust; that route now redirects here, see
 *      next.config.ts)
 *   4. Positions on the user's ranked issues (sourced from GUIDE_POSITIONS —
 *      the same store HUSH Guide uses, per the reuse decision for this phase)
 *   5. Claims checked (FactCheckCard, filtered to this person)
 *   6. Score history (flagship promise + trust-by-term) and 7. Career
 *      timeline — not named in the brief's 5-section spec, kept rather than
 *      cut, per the explicit call to keep everything from the old /trust and
 *      bio-tab content as extra sections rather than lose it.
 *
 * Linked from Feed rows, Guide race cards, Compare columns, and Stance
 * Check's reveal rows — all four already point here.
 */
export default function PoliticianView({
  politician: p,
  checks,
  positions,
  funding,
  stances,
}: {
  politician: Politician;
  checks: FactCheck[];
  /** This politician's sourced Guide positions, keyed by issue name. */
  positions: Record<string, IssuePosition>;
  /** null when this office has no FEC filing to show -- see FundingSection. */
  funding: FundingSummary | null;
  /** The Compare stance grid -- issue -> politicianId -> StanceCell -- used only to gate "Compare with…" (see isCustomCompareEligible). */
  stances: Record<string, Record<string, StanceCell>>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { saved, toggleSaved, picks, setPicks, topics } = usePrefs();
  const [ledgerStatus, setLedgerStatus] = useState<PromiseStatus | "All">("All");

  // What this politician actually has on file. Each gates a section that
  // would otherwise render an empty meter, an empty ledger or an empty
  // timeline -- all of which read as a claim ("scored zero", "kept no
  // promises") rather than as the absence of data they are.
  const hasScore = p.trust !== undefined;
  const hasLedger = p.promises.length > 0;
  const hasHistory = p.promises.length > 0 || p.timeline.length > 0 || p.terms.length > 0;
  const hasCareer = p.career.length > 0;

  // Fixed list, matching the brief's section order -- the two supplementary
  // sections below (Score history, Career) aren't part of it, same as they
  // aren't one of the 5 named sections in the original app IA restructure.
  // "The record" and "Promises" stay listed with nothing on file, because
  // both still render: they say why they are empty, which is the answer a
  // reader scrolled there for.
  useRegisterSectionNav([
    { id: "score", label: "The record" },
    { id: "ledger", label: "Promises" },
    { id: "positions", label: "Positions" },
    { id: "funding", label: "Funding" },
    { id: "claims-checked", label: "Claims checked" },
  ]);

  const scoreColor = trustBand(p.trust ?? 0);
  const split = promiseSplit(p);
  const isSaved = saved.includes(p.id);
  const ledgerRows = p.promises.filter((x) => ledgerStatus === "All" || x.status === ledgerStatus);
  const flagship = p.promises[0];
  const flagshipStyle = flagship ? STATUS_STYLE[flagship.status] : null;
  const compareEligible = isCustomCompareEligible(p, stances);

  function compareWith() {
    setPicks([p.id, ...picks.filter((x) => x !== p.id)].slice(0, 3));
    router.push("/compare");
  }

  return (
    <div style={{ padding: "24px 28px", display: "flex", flexDirection: "column", gap: 24 }}>
      {/* Feedback prompt, first thing on the page so a wrong or missing fact is
          easy to report. White card with a link that opens the feedback form. */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "baseline",
          gap: "4px 10px",
          padding: "14px 16px",
          background: C.white,
          border: `1px solid ${C.line}`,
          borderRadius: 10,
          boxShadow: "0 1px 4px rgba(20,17,12,0.06)",
        }}
      >
        <span style={{ fontSize: 13, lineHeight: 1.5, color: C.body }}>
          Candidate pages are still being built out. Some sections may be thin or empty. Where we
          haven&apos;t found a candidate&apos;s own words, we say so instead of guessing.
        </span>
        <button
          type="button"
          onClick={() => openFeedback({ kind: "wrong_info", context: p.name })}
          style={{ border: 0, background: "transparent", padding: 0, color: C.rust, fontSize: 13, cursor: "pointer", textDecoration: "underline" }}
        >
          Something wrong or missing? Tell us
        </button>
      </div>

      {/* 1. Header -- identity strip, no longer a side rail */}
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
          <div
            style={{
              width: 96,
              height: 96,
              flex: "0 0 96px",
              borderRadius: 10,
              background: C.tan,
              display: "flex",
              alignItems: "flex-end",
              padding: 8,
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element --
                a plain <img>, not next/image: these portraits come from the
                same public dataset the member records did, and routing 500+
                of them through the optimizer buys nothing. */}
            {p.portraitUrl ? (
              <img
                src={p.portraitUrl}
                alt={`Official portrait of ${p.name}`}
                style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
              />
            ) : (
              <span
                style={{
                  fontWeight: 600,
                  fontSize: 10,
                  letterSpacing: "0.1em",
                  textTransform: "uppercase",
                  background: C.sand,
                  padding: "3px 6px",
                  borderRadius: 4,
                }}
              >
                Portrait
              </span>
            )}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1, minWidth: 220 }}>
            <span style={{ fontFamily: cond, fontSize: 28, lineHeight: 1.05 }}>{p.name}</span>
            <span style={{ fontSize: 13, color: C.body }}>
              {/* "Running for" when the seat is sought rather than held -- see
                  Politician.isCandidate. Stating the office bare would say
                  this person holds it. */}
              {p.isCandidate ? "Running for " : ""}
              {p.office}
              {p.district ? `, ${p.district}` : ""} · {PARTY_LABEL[p.party]}
            </span>
            <span style={{ fontSize: 13, color: C.muted }}>
              {/* `since` is optional -- the member records carry no
                  first-year-in-office field, so the line omits it rather than
                  printing "In office since undefined". */}
              {p.since ? `In office since ${p.since} · ` : ""}next election Nov 3, 2026
            </span>
            {p.officialSiteUrl ? (
              <a
                href={p.officialSiteUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{ fontSize: 13, color: C.rust }}
              >
                Official site →
              </a>
            ) : null}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
              {p.tags.map((t) => (
                <span
                  key={t}
                  style={{
                    padding: "5px 10px",
                    borderRadius: 16,
                    background: C.shell,
                    fontSize: 12,
                    color: C.body,
                    whiteSpace: "nowrap",
                  }}
                >
                  {t}
                </span>
              ))}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8, flex: "0 0 200px" }}>
            <InkButton type="button" onClick={() => toggleSaved(p.id)}>
              {isSaved ? "Remove from my list" : "Save to my list"}
            </InkButton>
            {compareEligible ? (
              <GhostButton onClick={compareWith}>Compare with…</GhostButton>
            ) : (
              <span
                title={`HUSH. needs a full stance record and at least one tracked promise for ${p.name} before offering a comparison.`}
                style={{
                  padding: 12,
                  borderRadius: 7,
                  border: `1px solid ${C.line}`,
                  fontWeight: 600,
                  fontSize: 14,
                  letterSpacing: "0.08em",
                  textTransform: "uppercase",
                  textAlign: "center",
                  color: C.muted,
                }}
              >
                Compare with… (not enough data)
              </span>
            )}
          </div>
        </div>

        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: C.body, textWrap: "pretty", maxWidth: 720 }}>
          {p.bio}
        </p>
      </div>

      {/* Sections 2-7 */}
      <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
        {/* 2. The record.

            `hasScore` is false for everyone today: scoring a promise means
            judging whether it was kept, which takes a human reviewer, and Hush
            does not have one. Rather than draw the meter at zero -- which a
            reader would fairly take as "this official scored zero" -- the
            fallback says the score is not running and what is shown instead. */}
        {hasScore ? (
          <section id="score" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="stack-row" style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
              <Card
                style={{
                  flex: "0 0 210px",
                  padding: 16,
                  display: "flex",
                  flexDirection: "column",
                  gap: 3,
                }}
              >
                <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Kicker>HUSH. Score</Kicker>
                  <HushScoreInfoIcon politicianId={p.id} />
                </span>
                <span style={{ fontFamily: cond, fontSize: 56, lineHeight: 1, color: scoreColor }}>
                  {p.trust}
                </span>
                <span style={{ fontSize: 12, color: C.muted }}>{split.total} promises tracked</span>
              </Card>

              <Card
                style={{
                  flex: 1,
                  minWidth: 300,
                  padding: 16,
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                }}
              >
                <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
                  <span style={{ fontFamily: cond, fontSize: 18 }}>Promise breakdown</span>
                </div>

                {/*
                  Three distinguishable neutral shades, not one flat color --
                  unlike STATUS_STYLE's per-row treatment, this is a stacked
                  proportion bar, and a stacked bar with all-identical segments
                  is illegible (no visible boundary between them). Dark-to-
                  light (ink/body/faint) reads as three plain categories with
                  no good/bad association, the same way a legend would.
                */}
                <div
                  style={{
                    display: "flex",
                    height: 12,
                    borderRadius: 6,
                    overflow: "hidden",
                    background: C.shell,
                  }}
                >
                  <span style={{ width: `${split.keptPct}%`, background: C.ink }} />
                  <span style={{ width: `${split.progPct}%`, background: C.body }} />
                  <span style={{ width: `${split.brokenPct}%`, background: C.faint }} />
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {[
                    { points: 100, label: "Delivered aligned legislation", value: p.kept, color: C.ink },
                    { points: 50, label: "No clear action", value: p.prog, color: C.body },
                    { points: 0, label: "Contradicts what they said", value: p.broken, color: C.faint },
                  ].map((s) => (
                    <div key={s.label} style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                      <span style={{ width: 8, height: 8, borderRadius: 2, background: s.color, marginTop: 5, flex: "0 0 8px" }} />
                      <span style={{ fontSize: 12, color: C.muted, lineHeight: 1.45, flex: 1 }}>
                        <span style={{ fontFamily: cond, fontSize: 13, color: C.ink }}>{s.points}</span>
                        {" — "}
                        {s.label}
                      </span>
                      <span style={{ fontFamily: cond, fontSize: 22, flex: "0 0 auto" }}>{s.value}</span>
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          </section>
        ) : (
        <section id="score" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <Card style={{ padding: 18, display: "flex", flexDirection: "column", gap: 8 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Kicker>HUSH. Score</Kicker>
              <HushScoreInfoIcon politicianId={p.id} />
            </span>
            <span style={{ fontFamily: cond, fontSize: 20, lineHeight: 1.2 }}>Not scored yet</span>
            <span style={{ fontSize: 13, color: C.body, lineHeight: 1.55, maxWidth: 620 }}>
              A HUSH Score rates whether an official kept what they promised. Deciding that takes
              a person reading the promise and the record and making a call, and Hush does not
              have reviewers doing that work yet. Until it does there is no score here, rather
              than a number nobody stands behind.
            </span>
            <span style={{ fontSize: 13, color: C.body, lineHeight: 1.55, maxWidth: 620 }}>
              What this page shows instead is the record itself: the office {p.name} holds, the
              district they represent, and where to read their own words. Votes and funding
              appear below as they are loaded.
            </span>
          </Card>
        </section>
        )}

        {/* 3. Promise ledger -- same reasoning as the score above: no
            reviewer, so no ledger. The filter UI and the rows stay in the
            codebase rather than being rendered against an empty array. */}
        {hasLedger ? (
          <section id="ledger" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div
              style={{
                border: `1px solid ${C.line}`,
                borderRadius: 10,
                background: C.white,
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "12px 18px",
                  borderBottom: `1px solid ${C.line}`,
                  background: C.sand,
                  flexWrap: "wrap",
                }}
              >
                <span style={{ fontFamily: cond, fontSize: 17, marginRight: 6 }}>Promise ledger</span>
                {LEDGER_FILTERS.map((f) => (
                  <Chip key={f} on={ledgerStatus === f} onClick={() => setLedgerStatus(f)}>
                    {f}
                  </Chip>
                ))}
              </div>

              <div
                className="stack-grid-head"
                style={{
                  display: "grid",
                  gridTemplateColumns: LEDGER_GRID,
                  gap: 12,
                  padding: "10px 18px",
                  borderBottom: `1px solid ${C.line}`,
                  fontWeight: 600,
                  fontSize: 11,
                  letterSpacing: "0.14em",
                  textTransform: "uppercase",
                  color: C.muted,
                }}
              >
                <span>What they said</span>
                <span>Progress</span>
                <span>Checked</span>
                <span>Evidence</span>
              </div>

              {ledgerRows.map((row) => {
                const s = STATUS_STYLE[row.status];
                const fill = progressColor(row.progress);
                return (
                  <div
                    key={row.id}
                    className="row-hover stack-grid"
                    style={{
                      display: "grid",
                      gridTemplateColumns: LEDGER_GRID,
                      gap: 12,
                      padding: "12px 18px",
                      alignItems: "center",
                      borderBottom: `1px solid ${C.lineSoft}`,
                    }}
                  >
                    <span style={{ fontSize: 13, lineHeight: 1.4 }}>&ldquo;{row.text}&rdquo;</span>

                    <span
                      style={{ display: "flex", flexDirection: "column", gap: 5 }}
                      role="img"
                      aria-label={`${row.progress}% complete — ${row.status}`}
                    >
                      <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span
                          style={{
                            flex: 1,
                            height: 6,
                            borderRadius: 3,
                            background: C.shell,
                            display: "block",
                            overflow: "hidden",
                          }}
                        >
                          <span
                            style={{
                              display: "block",
                              height: 6,
                              borderRadius: 3,
                              width: `${row.progress}%`,
                              background: fill,
                            }}
                          />
                        </span>
                        <span
                          style={{
                            fontSize: 15,
                            color: fill,
                            width: 34,
                            textAlign: "right",
                            fontVariantNumeric: "tabular-nums",
                          }}
                        >
                          {row.progress}%
                        </span>
                      </span>
                      <span style={{ fontSize: 11, color: s.fg }}>{row.status}</span>
                    </span>

                    <span style={{ fontSize: 12, color: C.muted }}>{row.date}</span>
                    <span style={{ display: "flex", gap: 8, fontSize: 12, flexWrap: "wrap" }}>
                      {row.sources.map((src) => (
                        <span key={src} style={{ color: C.rust }}>
                          {src}
                        </span>
                      ))}
                    </span>
                  </div>
                );
              })}

              {ledgerRows.length === 0 ? (
                <div style={{ padding: "22px 18px", fontSize: 13, color: C.muted }}>
                  No promises with this status.
                </div>
              ) : null}
            </div>
          </section>
        ) : (
        <section id="ledger" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <Kicker>Promises</Kicker>
            <span style={{ fontFamily: cond, fontSize: 18 }}>Promise ledger</span>
          </div>
          <EmptyState>
            No promises are being tracked for {p.name} yet. The ledger records a specific thing
            an official said they would do and what has happened since, which takes a reviewer
            to establish. Nothing is listed until that work is done.
          </EmptyState>
        </section>
        )}

        {/* 4. Positions on the user's ranked issues */}
        <section id="positions" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <Kicker>Positions</Kicker>
            <span style={{ fontFamily: cond, fontSize: 18 }}>On the issues you ranked</span>
          </div>

          {topics.length === 0 ? (
            <EmptyState>
              You haven&apos;t ranked any issues yet.{" "}
              <Link href={`/profile/top-issues/start?next=${encodeURIComponent(pathname)}`} style={{ color: C.rust }}>
                Pick your top issues
              </Link>{" "}
              to see {p.name.split(" ").slice(-1)[0]}&apos;s positions on what matters to you.
            </EmptyState>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {topics.map((issue) => {
                const pos = positions[issue];
                return (
                  <div
                    key={issue}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "160px 1fr",
                      gap: 16,
                      padding: "14px 16px",
                      border: `1px solid ${C.line}`,
                      borderRadius: 10,
                      background: C.white,
                    }}
                  >
                    <span
                      style={{
                        fontWeight: 600,
                        fontSize: 15,
                        letterSpacing: "0.04em",
                        textTransform: "uppercase",
                      }}
                    >
                      {issue}
                    </span>
                    {pos ? (
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        {(() => {
                          const view = positionPresentation(pos);
                          return (
                            <p style={{ margin: 0, fontSize: 13, color: C.body, lineHeight: 1.5, fontStyle: view.quoted ? "italic" : "normal" }}>
                              {view.lead ? <strong style={{ fontWeight: 600 }}>{view.lead} </strong> : null}
                              {view.quoted ? <>&ldquo;{pos.excerpt}&rdquo;</> : pos.excerpt}
                            </p>
                          );
                        })()}
                        <SourceAttribution
                          kind={GUIDE_SOURCE_KIND[pos.sourceType]}
                          org={pos.sourceTitle}
                          date={pos.date}
                          href={pos.sourceUrl}
                          actionLabel="View original →"
                        />
                        <PositionNotice notice={positionNotice(pos.sourceType, pos.sourceTitle, pos.evidenceKind)} />
                        <button
                          type="button"
                          onClick={() => openFeedback({ kind: "wrong_info", context: `${p.name} · ${issue}` })}
                          style={{ alignSelf: "flex-start", border: 0, background: "transparent", padding: 0, color: C.muted, fontSize: 12, cursor: "pointer", textDecoration: "underline" }}
                        >
                          Report a problem with this
                        </button>
                      </div>
                    ) : (
                      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                        {(() => {
                          const checked = confirmedNoPositionDate(p.id, issue);
                          return checked ? (
                            <>
                              <span style={{ fontSize: 13, color: C.ink }}>Hasn&apos;t addressed this</span>
                              <span style={{ fontSize: 12, color: C.muted, lineHeight: 1.4 }}>
                                As of {formatCheckedDate(checked)}, HUSH. found no stated position on this issue in
                                this candidate&apos;s campaign materials or news coverage of the race. That is a
                                search result, not a statement that they have no view.
                              </span>
                            </>
                          ) : (
                            <>
                              <span style={{ fontSize: 13, color: C.ink }}>
                                No official position found
                              </span>
                              <span style={{ fontSize: 12, color: C.muted, lineHeight: 1.4 }}>
                                HUSH. couldn&apos;t find a stated position on this issue in the sources we track.
                              </span>
                            </>
                          );
                        })()}
                        <button
                          type="button"
                          onClick={() => openFeedback({ kind: "wrong_info", context: `${p.name} · ${issue}` })}
                          style={{ alignSelf: "flex-start", border: 0, background: "transparent", padding: 0, color: C.muted, fontSize: 12, cursor: "pointer", textDecoration: "underline" }}
                        >
                          Know where they stand? Send a source
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Campaign funding -- not one of the brief's original 5 sections,
            added per the campaign-funding brief. Placed after Positions and
            before Claims checked: like Positions, it's "what's true about
            this candidate independent of any one claim," not part of the
            promise ledger and not a fact-check verdict. */}
        <FundingSection funding={funding} politicianName={p.name} regime={filingRegime(p)} />

        {/* 5. Claims checked */}
        <section id="claims-checked" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <Kicker>Claims checked</Kicker>
            <span style={{ fontFamily: cond, fontSize: 18 }}>Fact-checks on {p.name}</span>
          </div>
          <VerdictKey />
          <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
            {checks.map((c) => (
              <FactCheckCard key={c.id} check={c} showSources={false} />
            ))}
            {checks.length === 0 ? (
              <EmptyState>No fact-checks filed for this official yet.</EmptyState>
            ) : null}
          </div>
        </section>

        {/* 6. Score history — kept from the old standalone /trust page rather
            than dropped; not one of the brief's 5 named sections. */}
        {hasHistory ? (
          <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <Kicker>Score history</Kicker>
              <span style={{ fontFamily: cond, fontSize: 18 }}>How the record built up</span>
            </div>

            {flagship && flagshipStyle ? (
              <div
                style={{
                  border: `1px solid ${C.line}`,
                  borderRadius: 10,
                  background: C.white,
                  padding: 18,
                  display: "flex",
                  flexDirection: "column",
                  gap: 16,
                }}
              >
                <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
                  <Kicker>Flagship promise</Kicker>
                  <span style={{ fontFamily: cond, fontSize: 19 }}>&ldquo;{flagship.text}&rdquo;</span>
                  <Pill bg={flagshipStyle.bg} fg={flagshipStyle.fg} style={{ marginLeft: "auto" }}>
                    {flagship.status}
                  </Pill>
                </div>

                <div style={{ display: "flex", alignItems: "flex-start", overflowX: "auto" }}>
                  {p.timeline.map((t) => (
                    <div
                      key={t.date}
                      style={{ flex: 1, minWidth: 130, display: "flex", flexDirection: "column", gap: 8 }}
                    >
                      <div style={{ display: "flex", alignItems: "center" }}>
                        {/*
                          `t.dot` (see TimelineEvent in lib/types.ts) is
                          documented as a verdict color -- navy for progress,
                          tan for slippage, rust for failure. Deliberately not
                          read here: the milestone label text is what tells
                          the reader what happened on this date, not the color
                          of its dot.
                        */}
                        <span
                          style={{ width: 12, height: 12, borderRadius: "50%", background: C.ink, flex: "0 0 12px" }}
                        />
                        <span style={{ flex: 1, height: 2, background: C.shell }} />
                      </div>
                      <Kicker size={13} color={C.muted} style={{ letterSpacing: "0.08em" }}>
                        {t.date}
                      </Kicker>
                      <span style={{ fontSize: 12, lineHeight: 1.45, paddingRight: 18, whiteSpace: "normal" }}>
                        {t.label}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div
              style={{
                border: `1px solid ${C.line}`,
                borderRadius: 10,
                background: C.white,
                padding: 18,
                display: "flex",
                flexDirection: "column",
                gap: 12,
              }}
            >
              <span style={{ fontFamily: cond, fontSize: 17 }}>Trust by term</span>
              <span style={{ fontSize: 12, color: C.muted, lineHeight: 1.45 }}>
                Score recalculated for each office held.
              </span>
              <div style={{ display: "flex", alignItems: "flex-end", gap: 14, height: 210 }}>
                {p.terms.map((t) => {
                  const color = trustBand(t.score);
                  return (
                    <div
                      key={t.label}
                      style={{
                        flex: 1,
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        gap: 8,
                        justifyContent: "flex-end",
                        height: "100%",
                      }}
                    >
                      <span style={{ fontFamily: cond, fontSize: 17, color }}>{t.score}</span>
                      <span
                        style={{
                          width: "100%",
                          borderRadius: "5px 5px 0 0",
                          background: color,
                          height: Math.round(t.score * 1.4),
                        }}
                      />
                      <span style={{ fontSize: 11, color: C.muted, textAlign: "center", lineHeight: 1.3 }}>
                        {t.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        ) : null}

        {/* 7. Career timeline — kept from the old "Bio & timeline" tab. */}
        {hasCareer ? (
          <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <Kicker>Career</Kicker>
              <span style={{ fontFamily: cond, fontSize: 18 }}>Timeline</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", paddingLeft: 6 }}>
              {p.career.map((c, i) => (
                <div key={c.year} style={{ display: "flex", gap: 16, alignItems: "flex-start" }}>
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      alignSelf: "stretch",
                      paddingTop: 4,
                    }}
                  >
                    <span
                      style={{ width: 11, height: 11, borderRadius: "50%", background: C.ink, flex: "0 0 11px" }}
                    />
                    {i < p.career.length - 1 ? (
                      <span style={{ flex: 1, width: 2, background: C.shell }} />
                    ) : null}
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 2, paddingBottom: 20 }}>
                    <Kicker size={13} style={{ letterSpacing: "0.1em" }}>
                      {c.year}
                    </Kicker>
                    <span style={{ fontSize: 14 }}>{c.what}</span>
                    <span style={{ fontSize: 12, color: C.muted }}>{c.detail}</span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}

function money(n: number | null): string {
  if (n == null) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(n);
}

const CONTRIBUTOR_TYPE_LABEL: Record<string, string> = {
  pac: "PAC",
  party_committee: "Party committee",
  other_committee: "Committee",
};

/**
 * Campaign funding, sourced from FEC filings -- see repo.ts's
 * getFundingSummary and 0006_campaign_funding.sql's header comment for the
 * content rules this renders under: individual donors are never named (only
 * the aggregate `individualContributionsTotal`), committees/PACs are named
 * individually, and nothing here is characterized as good or bad -- it's
 * reported, not judged, same as the rest of this page treats a record.
 *
 * Four states, in order of how "populated" the underlying data is:
 *   1. `funding === null` -- this office has no FEC filing at all (every
 *      state/local seed politician; federal ones not yet matched).
 *   2. Matched (fecCandidateId set) but `filings` is empty -- nothing has
 *      synced yet.
 *   3. Filings exist but at least one is missing totals or an individual
 *      total -- "Partial data" badge, still shows what's there.
 *   4. Full data -- latest filing's totals plus its named committee/PAC
 *      contributors, if any were reported.
 * Copy finalized in the phase-4 cleanup pass -- states 1 and 2 both read as
 * plain status, not an error, since neither one means anything went wrong.
 */
function FundingSection({
  funding,
  politicianName,
  regime,
}: {
  funding: FundingSummary | null;
  politicianName: string;
  regime: FilingRegime;
}) {
  const header = (
    <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
      <Kicker>Campaign funding</Kicker>
      <span style={{ fontFamily: cond, fontSize: 18 }}>{regime === "state" ? "State disclosure" : "Federal disclosure"}</span>
    </div>
  );

  // State 1: no FEC record to show. What we say depends on why.
  if (!funding) {
    if (regime === "state") {
      return (
        <section id="funding" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {header}
          <EmptyState>
            State candidates like {politicianName} file campaign finance reports with the Florida Division of
            Elections, not the FEC. HUSH. doesn&apos;t pull those numbers yet, so the official filings are the place to
            look.
          </EmptyState>
          <SourceAttribution
            kind="Official filings"
            org="Florida Division of Elections"
            href={FL_DOE_FINANCE_URL}
            actionLabel="Search Florida campaign finance →"
          />
        </section>
      );
    }
    if (regime === "federal") {
      return (
        <section id="funding" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {header}
          <EmptyState>
            HUSH. hasn&apos;t matched {politicianName} to an FEC record yet, so there are no numbers here. That is a gap
            on our side, not a sign they haven&apos;t filed.
          </EmptyState>
          <SourceAttribution
            kind="Official filings"
            org="FEC"
            href={FEC_CANDIDATES_URL}
            actionLabel="Search candidates on FEC.gov →"
          />
        </section>
      );
    }
    return (
      <section id="funding" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {header}
        <EmptyState>
          Campaign finance disclosure through the FEC only covers federal candidates. HUSH. doesn&apos;t have an FEC
          match for {politicianName}&apos;s office.
        </EmptyState>
      </section>
    );
  }

  // State 2: matched, nothing synced yet.
  if (funding.filings.length === 0) {
    return (
      <section id="funding" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {header}
        <EmptyState>
          HUSH. is tracking {politicianName}&apos;s FEC filings, but nothing has synced from the FEC yet. Check back
          soon.
        </EmptyState>
      </section>
    );
  }

  const latest = funding.filings[0];
  const isPartial = funding.filings.some(
    (f) => f.totalRaised == null || f.totalSpent == null || f.individualContributionsTotal == null,
  );

  return (
    <section id="funding" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        {header}
        {isPartial ? (
          <Pill bg={C.shell} fg={C.muted}>
            Partial data
          </Pill>
        ) : null}
        <span style={{ marginLeft: "auto", fontSize: 12, color: C.muted }}>
          {latest.periodLabel}
          {funding.lastSyncedAt ? ` · synced ${new Date(funding.lastSyncedAt).toLocaleDateString()}` : ""}
        </span>
      </div>

      <Card style={{ padding: 18, display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 12 }}>
          {[
            { label: "Total raised", value: latest.totalRaised },
            { label: "Total spent", value: latest.totalSpent },
            { label: "Cash on hand", value: latest.cashOnHand },
            { label: "From individuals", value: latest.individualContributionsTotal },
          ].map((s) => (
            <div key={s.label} style={{ display: "flex", flexDirection: "column" }}>
              <span style={{ fontSize: 11, color: C.muted, letterSpacing: "0.08em", textTransform: "uppercase" }}>
                {s.label}
              </span>
              <span style={{ fontFamily: cond, fontSize: 22 }}>{money(s.value)}</span>
            </div>
          ))}
        </div>

        <p style={{ margin: 0, fontSize: 11, color: C.muted, lineHeight: 1.4 }}>
          &ldquo;From individuals&rdquo; is a total only -- HUSH. never publishes individual donor names or employers.
          &ldquo;Total raised&rdquo; is everything the campaign reported receiving, including any loans the candidate
          made to their own campaign.
        </p>

        {latest.contributors.length > 0 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, borderTop: `1px solid ${C.line}`, paddingTop: 14 }}>
            <span style={{ fontSize: 12, fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", color: C.muted }}>
              Committee &amp; PAC contributions
            </span>
            {latest.contributors.map((c, i) => (
              <div
                key={`${c.committeeName}-${i}`}
                style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13 }}
              >
                <span style={{ flex: 1 }}>{c.committeeName}</span>
                <span style={{ fontSize: 11, color: C.muted }}>{CONTRIBUTOR_TYPE_LABEL[c.contributorType]}</span>
                <span style={{ fontVariantNumeric: "tabular-nums" }}>{money(c.amount)}</span>
              </div>
            ))}
          </div>
        ) : null}

        <SourceAttribution kind="Official filing" org="FEC" href={latest.sourceUrl} actionLabel="View on FEC.gov →" />
      </Card>
    </section>
  );
}
