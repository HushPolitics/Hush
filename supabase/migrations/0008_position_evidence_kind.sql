-- APPLIED to production 2026-12-30 (Supabase SQL editor), with Hunter's approval.
-- Final state: three nullable columns, three check constraints (the vote-direction
-- one validated against every row after the direction load), one index.
--
-- Why: candidate_positions rows for sponsored bills and floor votes currently
-- store a bill title or vote-page title in `excerpt`, and the UI renders every
-- non-Summary excerpt in quotation marks as the candidate's own words. The
-- table has no place to record what kind of evidence a row is, which bill it
-- is about, or how the member voted.
--
-- This migration is additive only: new nullable columns, a check constraint,
-- and an index. No existing row changes. No existing query breaks.
-- The backfill is recorded in 0008b_backfill_evidence_kind.sql.

alter table candidate_positions
  add column if not exists evidence_kind text,
  add column if not exists bill_id text,
  add column if not exists vote_direction text;

-- evidence_kind:
--   own_words       their own statement (site, speech, release, op-ed, interview, debate, questionnaire)
--   sponsored_bill  they sponsored or co-sponsored the bill named in excerpt
--   floor_vote      a recorded floor vote; vote_direction says which way
--   summary         neutral summary written by HUSH. (no quote)
-- NULL means "not yet classified"; the app treats NULL like own_words only for
-- rows whose source_kind is not a legislature bill/vote page (see backfill).
alter table candidate_positions
  drop constraint if exists candidate_positions_evidence_kind_check,
  add constraint candidate_positions_evidence_kind_check
    check (evidence_kind is null or evidence_kind in ('own_words','sponsored_bill','floor_vote','summary'));

alter table candidate_positions
  drop constraint if exists candidate_positions_vote_direction_check,
  add constraint candidate_positions_vote_direction_check
    check (vote_direction is null or vote_direction in ('yea','nay','absent','excused','not_voting'));

-- A vote row must say which way; a non-vote row must not carry a direction.
alter table candidate_positions
  drop constraint if exists candidate_positions_vote_requires_direction,
  add constraint candidate_positions_vote_requires_direction
    check (
      (evidence_kind = 'floor_vote' and vote_direction is not null)
      or (evidence_kind is distinct from 'floor_vote' and vote_direction is null)
      or evidence_kind is null
    ) not valid;  -- added NOT VALID, dropped while votes were typed, re-added and validated after directions loaded

create index if not exists candidate_positions_evidence_kind_idx
  on candidate_positions (evidence_kind);

