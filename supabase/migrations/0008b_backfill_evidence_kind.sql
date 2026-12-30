-- APPLIED to production 2026-12-30 (Supabase SQL editor). Record of what ran.
-- Existing rows only; no row was inserted or deleted.

-- 1. Colorado floor votes (169 rows). The vote_requires_direction constraint was
--    dropped first, because a vote cannot be typed before its direction is known.
alter table candidate_positions drop constraint if exists candidate_positions_vote_requires_direction;
update candidate_positions
set evidence_kind = 'floor_vote',
    bill_id = upper(substring(source_title from '(?i)^([a-z]{2,4}[0-9]{2}-[0-9]{3,4})'))
where evidence_kind is null and verified and source_kind <> 'Summary'
  and source_url ~* 'leg\.colorado\.gov/bill_votes/';

-- 2. Colorado sponsored bills (359 rows). Special-session ids (HB24B-1008) have a letter.
update candidate_positions
set evidence_kind = 'sponsored_bill',
    bill_id = upper(substring(source_url from '(?i)leg\.colorado\.gov/bills/([a-z]{2,4}[0-9]{2}[a-z]?-[0-9]{3,4})'))
where evidence_kind is null and verified and source_kind <> 'Summary'
  and source_url ~* 'leg\.colorado\.gov/bills/';

-- 3. Vote direction for all 169 Colorado vote rows: read from each of the 31 live
--    bill_votes pages and loaded per (page id, member), guarded by
--    "vote_direction is null". Result: 95 yea, 74 nay. Then the rule was restored:
alter table candidate_positions add constraint candidate_positions_vote_requires_direction
  check ((evidence_kind = 'floor_vote' and vote_direction is not null)
      or (evidence_kind is distinct from 'floor_vote' and vote_direction is null)
      or evidence_kind is null) not valid;
alter table candidate_positions validate constraint candidate_positions_vote_requires_direction;

-- 4. Georgia, Florida and federal bill pages (1,314 rows) typed sponsored_bill after a
--    75-row sample (25 per state) against the live pages found every row to be a bill
--    the person sponsored or co-sponsored. Rows whose title or excerpt mentions a vote
--    were left untyped for individual review (78 rows with Summary rows included).
--    Federal bill_id is derived from the congress.gov URL (S.2416, H.R.123, S.Res.824).
--    Georgia and Florida bill_id stays null: their URLs carry an internal id, not the bill number.
update candidate_positions
set evidence_kind = 'sponsored_bill',
    bill_id = case when source_url ~ 'congress\.gov/bill/[0-9]+th-congress/[a-z-]+/[0-9]+' then
      (case (regexp_match(source_url,'congress\.gov/bill/[0-9]+th-congress/([a-z-]+)/([0-9]+)'))[1]
         when 'senate-bill' then 'S.' when 'house-bill' then 'H.R.'
         when 'senate-resolution' then 'S.Res.' when 'house-resolution' then 'H.Res.'
         when 'senate-joint-resolution' then 'S.J.Res.' when 'house-joint-resolution' then 'H.J.Res.'
         when 'senate-concurrent-resolution' then 'S.Con.Res.' when 'house-concurrent-resolution' then 'H.Con.Res.' end
       || (regexp_match(source_url,'congress\.gov/bill/[0-9]+th-congress/([a-z-]+)/([0-9]+)'))[2]) end
where evidence_kind is null and verified and source_kind <> 'Summary'
  and source_url ~ '(legis\.ga\.gov/legislation|congress\.gov/bill/|flsenate\.gov/Session/Bill|flhouse\.gov/Sections/Bills)'
  and not (coalesce(source_title,'') ~* '(vote|roll call|yea|nay|passed|passage)' or excerpt ~* '(voted|roll call|yea|nay)');
