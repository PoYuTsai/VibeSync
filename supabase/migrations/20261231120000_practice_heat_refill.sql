-- practice-chat heat refill (2026-12-31) — 練習室升溫「小失誤補得快」
--
-- Additive only: three nullable columns, three new functions, their grants.
-- Existing functions (`update_practice_learning_state`,
-- `commit_practice_chat_turn`, ...) are NOT redefined, so the Edge code that is
-- live today behaves the same before and after this file is applied. The Edge
-- code that uses the two new functions fails open when they are missing.
--
-- What it stores: `heat_refill` = points a small slip took off that he has not
-- earned back yet (0..8). It lives on the session row, next to the scores, and
-- is written in the SAME statement as the scores, guarded by the same
-- compare-and-swap. A request that read an old refill can therefore never
-- spend it twice: its write does not match and it gets the current values back.
--
-- v3 (2027-01-01, Bruce: "照實際少掉的度數記"): `update_practice_learning_state_v3`
-- counts the degrees the stored temperature ACTUALLY moved, not the points the
-- judge took off: at 2 degrees a -4 turn only loses 2, at 0 it loses nothing and
-- leaves no refill. Its caller sends a rule (`p_heat_refill_rule`), not the new
-- number; the function derives it from the score change it writes in the same
-- statement, after its own per-turn cap and the 0..100 clamp.
-- `update_practice_learning_state_v2` (caller sends the number) is kept
-- unchanged for Edge code deployed before v3. Both write the same three columns
-- under the same compare-and-swap and the same validity rules, so turns written
-- by either one can interleave on a row.
--
-- A stored refill counts only when all three hold; otherwise it reads as "none":
--   1. Validity stamp: `heat_refill_at` equals `temperature_updated_at` (both
--      set to the same `now()` here). Any writer that changes the score without
--      knowing about the refill (the old RPC, or the new Edge code with the
--      flag off) moves `temperature_updated_at` only, and the two stop matching.
--   2. Character: `heat_refill_profile_id` equals the character of the request.
--      A session that switches character starts from none.
--   3. Range: the number is 0..8. There is deliberately no CHECK constraint
--      (validating one scans the table under this file's lock); the writer
--      rejects out-of-range input and both readers ignore out-of-range rows.
--
-- After applying, verify: the three columns exist; the three functions
-- (`get_practice_heat_refill`, `update_practice_learning_state_v2`,
-- `update_practice_learning_state_v3`) exist, are SECURITY DEFINER with
-- search_path=public, and anon / authenticated calls are denied.
--
-- Rollback (non-destructive for the rest of the row):
--   DROP FUNCTION IF EXISTS public.update_practice_learning_state_v3(
--     UUID, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, TEXT, TEXT, INTEGER, TEXT);
--   DROP FUNCTION IF EXISTS public.update_practice_learning_state_v2(
--     UUID, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, TEXT, TEXT, INTEGER, INTEGER);
--   DROP FUNCTION IF EXISTS public.get_practice_heat_refill(UUID, TEXT, TEXT);
--   ALTER TABLE public.practice_chat_sessions
--     DROP COLUMN IF EXISTS heat_refill,
--     DROP COLUMN IF EXISTS heat_refill_at,
--     DROP COLUMN IF EXISTS heat_refill_profile_id;

-- Adding nullable columns without a default only touches the catalog, but it
-- needs ACCESS EXCLUSIVE on a table every chat turn writes. Do not queue behind
-- a long transaction (and make every chat turn queue behind us): if the lock is
-- not free within 3s, fail and retry at a quieter moment. Nothing else in this
-- file scans or rewrites the table.
-- SET LOCAL only works inside a transaction: apply the whole file in one
-- transaction (same convention as 20261222120000_practice_guide_progress.sql);
-- a failure rolls the whole file back and it can be re-run as is.
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.practice_chat_sessions
  ADD COLUMN IF NOT EXISTS heat_refill SMALLINT,
  ADD COLUMN IF NOT EXISTS heat_refill_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS heat_refill_profile_id TEXT;

-- Read the refill this session still holds for this character. Always returns
-- exactly one row. `heat_refill` is NULL when there is none that counts (see the
-- three conditions at the top of this file).
CREATE OR REPLACE FUNCTION public.get_practice_heat_refill(
  p_user_id    UUID,
  p_session_id TEXT,
  p_profile_id TEXT
)
RETURNS TABLE(session_exists BOOLEAN, heat_refill INTEGER)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'get_practice_heat_refill: p_user_id is required';
  END IF;
  IF p_session_id IS NULL OR length(p_session_id) = 0 OR length(p_session_id) > 64 THEN
    RAISE EXCEPTION 'get_practice_heat_refill: invalid p_session_id';
  END IF;
  IF p_profile_id IS NULL OR length(p_profile_id) = 0 OR length(p_profile_id) > 80 THEN
    RAISE EXCEPTION 'get_practice_heat_refill: invalid p_profile_id';
  END IF;

  SELECT TRUE,
         CASE
           WHEN s.heat_refill_at IS NOT NULL
             AND s.heat_refill_at = s.temperature_updated_at
             AND s.heat_refill_profile_id = p_profile_id
             AND s.heat_refill BETWEEN 0 AND 8
           THEN s.heat_refill::INTEGER
         END
    INTO session_exists, heat_refill
  FROM public.practice_chat_sessions s
  WHERE s.user_id = p_user_id
    AND s.session_id = p_session_id
    AND s.practice_mode IN ('beginner', 'game');

  IF session_exists IS NULL THEN
    session_exists := FALSE;
    heat_refill := NULL;
  END IF;
  RETURN NEXT;
END;
$$;

-- Same contract as `update_practice_learning_state` (20260708143000) plus the
-- refill: the row is written only when the two scores AND the stored refill
-- that counts for this character all match what the caller computed from. On a
-- mismatch nothing is written and the current values come back, exactly like
-- the original.
--   p_profile_id            the character of this request; written with the refill.
--   p_expected_heat_refill  NULL = "the row holds none that counts"; else 0..8.
--   p_new_heat_refill       0..8, required.
CREATE OR REPLACE FUNCTION public.update_practice_learning_state_v2(
  p_user_id                    UUID,
  p_session_id                 TEXT,
  p_expected_temperature_score INTEGER,
  p_expected_familiarity_score INTEGER,
  p_temperature_delta          INTEGER,
  p_familiarity_delta          INTEGER,
  p_partner_mood               TEXT,
  p_partner_inner_thought      TEXT,
  p_profile_id                 TEXT,
  p_expected_heat_refill       INTEGER,
  p_new_heat_refill            INTEGER
)
RETURNS TABLE(
  updated BOOLEAN,
  temperature_score INTEGER,
  familiarity_score INTEGER,
  partner_mood TEXT,
  partner_inner_thought TEXT,
  heat_refill INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_expected_temperature   INTEGER;
  v_expected_familiarity   INTEGER;
  v_temperature_delta      INTEGER;
  v_familiarity_delta      INTEGER;
  v_delta_limit            INTEGER;
  v_practice_mode          TEXT;
  v_new_temperature        INTEGER;
  v_new_familiarity        INTEGER;
  v_partner_mood           TEXT;
  v_partner_inner_thought  TEXT;
  v_rows                   INTEGER;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'update_practice_learning_state_v2: p_user_id is required';
  END IF;
  IF p_session_id IS NULL OR length(p_session_id) = 0 OR length(p_session_id) > 64 THEN
    RAISE EXCEPTION 'update_practice_learning_state_v2: invalid p_session_id';
  END IF;
  IF p_expected_temperature_score IS NULL THEN
    RAISE EXCEPTION 'update_practice_learning_state_v2: p_expected_temperature_score is required';
  END IF;
  IF p_expected_familiarity_score IS NULL THEN
    RAISE EXCEPTION 'update_practice_learning_state_v2: p_expected_familiarity_score is required';
  END IF;
  IF p_temperature_delta IS NULL THEN
    RAISE EXCEPTION 'update_practice_learning_state_v2: p_temperature_delta is required';
  END IF;
  IF p_familiarity_delta IS NULL THEN
    RAISE EXCEPTION 'update_practice_learning_state_v2: p_familiarity_delta is required';
  END IF;
  IF p_profile_id IS NULL OR length(p_profile_id) = 0 OR length(p_profile_id) > 80 THEN
    RAISE EXCEPTION 'update_practice_learning_state_v2: invalid p_profile_id';
  END IF;
  IF p_expected_heat_refill IS NOT NULL
    AND (p_expected_heat_refill < 0 OR p_expected_heat_refill > 8) THEN
    RAISE EXCEPTION 'update_practice_learning_state_v2: invalid p_expected_heat_refill';
  END IF;
  IF p_new_heat_refill IS NULL OR p_new_heat_refill < 0 OR p_new_heat_refill > 8 THEN
    RAISE EXCEPTION 'update_practice_learning_state_v2: invalid p_new_heat_refill';
  END IF;

  v_expected_temperature := CASE
    WHEN p_expected_temperature_score < 0 THEN 0
    WHEN p_expected_temperature_score > 100 THEN 100
    ELSE p_expected_temperature_score
  END;

  v_expected_familiarity := CASE
    WHEN p_expected_familiarity_score < 0 THEN 0
    WHEN p_expected_familiarity_score > 100 THEN 100
    ELSE p_expected_familiarity_score
  END;

  v_partner_mood := COALESCE(NULLIF(btrim(p_partner_mood), ''), 'neutral');
  IF v_partner_mood NOT IN (
    'neutral', 'curious', 'amused', 'comfortable', 'guarded', 'annoyed'
  ) THEN
    RAISE EXCEPTION 'update_practice_learning_state_v2: invalid p_partner_mood';
  END IF;
  v_partner_inner_thought := NULLIF(left(btrim(COALESCE(p_partner_inner_thought, '')), 80), '');

  SELECT s.practice_mode
    INTO v_practice_mode
  FROM public.practice_chat_sessions s
  WHERE s.user_id = p_user_id
    AND s.session_id = p_session_id;

  v_delta_limit := CASE WHEN v_practice_mode = 'game' THEN 18 ELSE 12 END;
  v_temperature_delta := GREATEST(-v_delta_limit, LEAST(v_delta_limit, p_temperature_delta));
  v_familiarity_delta := GREATEST(-v_delta_limit, LEAST(v_delta_limit, p_familiarity_delta));
  v_new_temperature := GREATEST(0, LEAST(100, v_expected_temperature + v_temperature_delta));
  v_new_familiarity := GREATEST(0, LEAST(100, v_expected_familiarity + v_familiarity_delta));

  -- One statement: scores and refill move together or not at all. Under READ
  -- COMMITTED a concurrent writer makes this statement re-check its WHERE on
  -- the committed row, so two requests can never both pass with the same
  -- expected values.
  UPDATE public.practice_chat_sessions AS s
  SET temperature_score = v_new_temperature,
      familiarity_score = v_new_familiarity,
      partner_mood = v_partner_mood,
      partner_inner_thought = v_partner_inner_thought,
      partner_state_updated_at = now(),
      temperature_updated_at = now(),
      heat_refill = p_new_heat_refill,
      heat_refill_at = now(),
      heat_refill_profile_id = p_profile_id,
      updated_at = now()
  WHERE s.user_id = p_user_id
    AND s.session_id = p_session_id
    AND s.practice_mode IN ('beginner', 'game')
    AND s.temperature_score = v_expected_temperature
    AND s.familiarity_score = v_expected_familiarity
    AND (
      CASE
        WHEN s.heat_refill_at IS NOT NULL
          AND s.heat_refill_at = s.temperature_updated_at
          AND s.heat_refill_profile_id = p_profile_id
          AND s.heat_refill BETWEEN 0 AND 8
        THEN s.heat_refill::INTEGER
      END
    ) IS NOT DISTINCT FROM p_expected_heat_refill;

  GET DIAGNOSTICS v_rows = ROW_COUNT;

  updated := v_rows > 0;
  IF updated THEN
    temperature_score := v_new_temperature;
    familiarity_score := v_new_familiarity;
    partner_mood := v_partner_mood;
    partner_inner_thought := v_partner_inner_thought;
    heat_refill := p_new_heat_refill;
  ELSE
    SELECT s.temperature_score, s.familiarity_score, s.partner_mood, s.partner_inner_thought,
           CASE
             WHEN s.heat_refill_at IS NOT NULL
               AND s.heat_refill_at = s.temperature_updated_at
               AND s.heat_refill_profile_id = p_profile_id
               AND s.heat_refill BETWEEN 0 AND 8
             THEN s.heat_refill::INTEGER
           END
      INTO temperature_score, familiarity_score, partner_mood, partner_inner_thought, heat_refill
    FROM public.practice_chat_sessions s
    WHERE s.user_id = p_user_id
      AND s.session_id = p_session_id
      AND s.practice_mode IN ('beginner', 'game');
  END IF;
  RETURN NEXT;
END;
$$;

-- `update_practice_learning_state_v3` (2027-01-01): same contract as
-- `update_practice_learning_state_v2` above, except that the caller does not
-- send the new refill. It sends a rule and this function derives the number
-- from the temperature change it is writing (see "v3" at the top of this file).
-- v2 stays exactly as it was: Edge code that is already deployed calls it with
-- `p_new_heat_refill`, and dropping or changing that signature would send those
-- calls to the old RPC, which invalidates a refill that still counts.
-- Same contract as `update_practice_learning_state` (20260708143000) plus the
-- refill: the row is written only when the two scores AND the stored refill
-- that counts for this character all match what the caller computed from. On a
-- mismatch nothing is written and the current values come back, exactly like
-- the original.
--   p_profile_id            the character of this request; written with the refill.
--   p_expected_heat_refill  NULL = "the row holds none that counts"; else 0..8.
--   p_heat_refill_rule      what this turn does to the refill, required:
--     'track'  small slip or ordinary turn: new = carried - (degrees the stored
--              temperature moves in this write), kept within 0..8. A drop adds
--              what was really lost; a rise pays it back; no move, no change.
--     'keep'   the turn does not count (he set the topic aside): unchanged.
--     'clear'  a big mistake: 0.
--   "carried" is p_expected_heat_refill (NULL counts as 0). The write only
--   happens when the row's temperature and its refill that counts equal the
--   expected ones, so the number is always derived from the row's own values.
CREATE OR REPLACE FUNCTION public.update_practice_learning_state_v3(
  p_user_id                    UUID,
  p_session_id                 TEXT,
  p_expected_temperature_score INTEGER,
  p_expected_familiarity_score INTEGER,
  p_temperature_delta          INTEGER,
  p_familiarity_delta          INTEGER,
  p_partner_mood               TEXT,
  p_partner_inner_thought      TEXT,
  p_profile_id                 TEXT,
  p_expected_heat_refill       INTEGER,
  p_heat_refill_rule           TEXT
)
RETURNS TABLE(
  updated BOOLEAN,
  temperature_score INTEGER,
  familiarity_score INTEGER,
  partner_mood TEXT,
  partner_inner_thought TEXT,
  heat_refill INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_expected_temperature   INTEGER;
  v_expected_familiarity   INTEGER;
  v_temperature_delta      INTEGER;
  v_familiarity_delta      INTEGER;
  v_delta_limit            INTEGER;
  v_practice_mode          TEXT;
  v_new_temperature        INTEGER;
  v_new_familiarity        INTEGER;
  v_partner_mood           TEXT;
  v_partner_inner_thought  TEXT;
  v_new_heat_refill        INTEGER;
  v_rows                   INTEGER;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'update_practice_learning_state_v3: p_user_id is required';
  END IF;
  IF p_session_id IS NULL OR length(p_session_id) = 0 OR length(p_session_id) > 64 THEN
    RAISE EXCEPTION 'update_practice_learning_state_v3: invalid p_session_id';
  END IF;
  IF p_expected_temperature_score IS NULL THEN
    RAISE EXCEPTION 'update_practice_learning_state_v3: p_expected_temperature_score is required';
  END IF;
  IF p_expected_familiarity_score IS NULL THEN
    RAISE EXCEPTION 'update_practice_learning_state_v3: p_expected_familiarity_score is required';
  END IF;
  IF p_temperature_delta IS NULL THEN
    RAISE EXCEPTION 'update_practice_learning_state_v3: p_temperature_delta is required';
  END IF;
  IF p_familiarity_delta IS NULL THEN
    RAISE EXCEPTION 'update_practice_learning_state_v3: p_familiarity_delta is required';
  END IF;
  IF p_profile_id IS NULL OR length(p_profile_id) = 0 OR length(p_profile_id) > 80 THEN
    RAISE EXCEPTION 'update_practice_learning_state_v3: invalid p_profile_id';
  END IF;
  IF p_expected_heat_refill IS NOT NULL
    AND (p_expected_heat_refill < 0 OR p_expected_heat_refill > 8) THEN
    RAISE EXCEPTION 'update_practice_learning_state_v3: invalid p_expected_heat_refill';
  END IF;
  IF p_heat_refill_rule IS NULL
    OR p_heat_refill_rule NOT IN ('track', 'keep', 'clear') THEN
    RAISE EXCEPTION 'update_practice_learning_state_v3: invalid p_heat_refill_rule';
  END IF;

  v_expected_temperature := CASE
    WHEN p_expected_temperature_score < 0 THEN 0
    WHEN p_expected_temperature_score > 100 THEN 100
    ELSE p_expected_temperature_score
  END;

  v_expected_familiarity := CASE
    WHEN p_expected_familiarity_score < 0 THEN 0
    WHEN p_expected_familiarity_score > 100 THEN 100
    ELSE p_expected_familiarity_score
  END;

  v_partner_mood := COALESCE(NULLIF(btrim(p_partner_mood), ''), 'neutral');
  IF v_partner_mood NOT IN (
    'neutral', 'curious', 'amused', 'comfortable', 'guarded', 'annoyed'
  ) THEN
    RAISE EXCEPTION 'update_practice_learning_state_v3: invalid p_partner_mood';
  END IF;
  v_partner_inner_thought := NULLIF(left(btrim(COALESCE(p_partner_inner_thought, '')), 80), '');

  SELECT s.practice_mode
    INTO v_practice_mode
  FROM public.practice_chat_sessions s
  WHERE s.user_id = p_user_id
    AND s.session_id = p_session_id;

  v_delta_limit := CASE WHEN v_practice_mode = 'game' THEN 18 ELSE 12 END;
  v_temperature_delta := GREATEST(-v_delta_limit, LEAST(v_delta_limit, p_temperature_delta));
  v_familiarity_delta := GREATEST(-v_delta_limit, LEAST(v_delta_limit, p_familiarity_delta));
  v_new_temperature := GREATEST(0, LEAST(100, v_expected_temperature + v_temperature_delta));
  v_new_familiarity := GREATEST(0, LEAST(100, v_expected_familiarity + v_familiarity_delta));

  -- Degrees actually lost or regained = the change this write makes to the
  -- stored temperature (after the per-turn cap and the 0..100 clamp above),
  -- never the requested delta. The UPDATE below only matches a row whose
  -- temperature is v_expected_temperature and whose refill that counts is
  -- p_expected_heat_refill, so both operands are the row's own values.
  v_new_heat_refill := CASE p_heat_refill_rule
    WHEN 'keep' THEN COALESCE(p_expected_heat_refill, 0)
    WHEN 'clear' THEN 0
    ELSE GREATEST(0, LEAST(8,
      COALESCE(p_expected_heat_refill, 0) - (v_new_temperature - v_expected_temperature)))
  END;

  -- One statement: scores and refill move together or not at all. Under READ
  -- COMMITTED a concurrent writer makes this statement re-check its WHERE on
  -- the committed row, so two requests can never both pass with the same
  -- expected values.
  UPDATE public.practice_chat_sessions AS s
  SET temperature_score = v_new_temperature,
      familiarity_score = v_new_familiarity,
      partner_mood = v_partner_mood,
      partner_inner_thought = v_partner_inner_thought,
      partner_state_updated_at = now(),
      temperature_updated_at = now(),
      heat_refill = v_new_heat_refill,
      heat_refill_at = now(),
      heat_refill_profile_id = p_profile_id,
      updated_at = now()
  WHERE s.user_id = p_user_id
    AND s.session_id = p_session_id
    AND s.practice_mode IN ('beginner', 'game')
    AND s.temperature_score = v_expected_temperature
    AND s.familiarity_score = v_expected_familiarity
    AND (
      CASE
        WHEN s.heat_refill_at IS NOT NULL
          AND s.heat_refill_at = s.temperature_updated_at
          AND s.heat_refill_profile_id = p_profile_id
          AND s.heat_refill BETWEEN 0 AND 8
        THEN s.heat_refill::INTEGER
      END
    ) IS NOT DISTINCT FROM p_expected_heat_refill;

  GET DIAGNOSTICS v_rows = ROW_COUNT;

  updated := v_rows > 0;
  IF updated THEN
    temperature_score := v_new_temperature;
    familiarity_score := v_new_familiarity;
    partner_mood := v_partner_mood;
    partner_inner_thought := v_partner_inner_thought;
    heat_refill := v_new_heat_refill;
  ELSE
    SELECT s.temperature_score, s.familiarity_score, s.partner_mood, s.partner_inner_thought,
           CASE
             WHEN s.heat_refill_at IS NOT NULL
               AND s.heat_refill_at = s.temperature_updated_at
               AND s.heat_refill_profile_id = p_profile_id
               AND s.heat_refill BETWEEN 0 AND 8
             THEN s.heat_refill::INTEGER
           END
      INTO temperature_score, familiarity_score, partner_mood, partner_inner_thought, heat_refill
    FROM public.practice_chat_sessions s
    WHERE s.user_id = p_user_id
      AND s.session_id = p_session_id
      AND s.practice_mode IN ('beginner', 'game');
  END IF;
  RETURN NEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_practice_heat_refill(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_practice_heat_refill(UUID, TEXT, TEXT)
  TO service_role;

REVOKE EXECUTE ON FUNCTION public.update_practice_learning_state_v2(UUID, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, TEXT, TEXT, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_practice_learning_state_v2(UUID, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, TEXT, TEXT, INTEGER, INTEGER)
  TO service_role;

REVOKE EXECUTE ON FUNCTION public.update_practice_learning_state_v3(UUID, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, TEXT, TEXT, INTEGER, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_practice_learning_state_v3(UUID, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, TEXT, TEXT, TEXT, INTEGER, TEXT)
  TO service_role;

NOTIFY pgrst, 'reload schema';
