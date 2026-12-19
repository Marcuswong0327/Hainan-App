-- =============================================================================
-- Loan Analytics Monthly Summary, Date-Tracked Billing & Atomic Payment RPCs
-- Additive, idempotent migration safe to run in Supabase SQL Editor or db push.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) Additive columns on study_loan_payments
-- -----------------------------------------------------------------------------
ALTER TABLE public.study_loan_payments
  ADD COLUMN IF NOT EXISTS payment_date DATE;

ALTER TABLE public.study_loan_payments
  ADD COLUMN IF NOT EXISTS notes TEXT;

ALTER TABLE public.study_loan_payments
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

ALTER TABLE public.study_loan_payments
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

UPDATE public.study_loan_payments
SET updated_at = COALESCE(paid_at, now())
WHERE updated_at IS NULL;

-- -----------------------------------------------------------------------------
-- 2) Targeted composite & partial indexes
-- -----------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_study_loan_payments_idempotency_key
  ON public.study_loan_payments (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_study_loan_payments_dated_recipient
  ON public.study_loan_payments (payment_date, recipient_id)
  WHERE payment_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_study_loan_payments_recipient_date
  ON public.study_loan_payments (recipient_id, payment_date DESC NULLS LAST, paid_at DESC);

-- -----------------------------------------------------------------------------
-- 3) Internal super_admin authorization helper (fail-closed)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._assert_super_admin()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND role = 'super_admin'
  ) THEN
    RAISE EXCEPTION 'Forbidden: super_admin role required'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public._assert_super_admin() FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4) Atomic write RPC: record_loan_payment
--    Locks recipient row FOR UPDATE, inserts payment (idempotent), recomputes
--    total_paid & status in a single transaction.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_loan_payment(
  p_recipient_id UUID,
  p_amount INTEGER,
  p_payment_date DATE,
  p_receipt_path TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS TABLE (
  payment_id UUID,
  recipient_id UUID,
  amount INTEGER,
  payment_date DATE,
  paid_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  receipt_path TEXT,
  notes TEXT,
  recipient_total_paid INTEGER,
  recipient_status TEXT,
  recipient_updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_loan_amount INTEGER;
  v_total_paid INTEGER;
  v_status TEXT;
  v_now TIMESTAMPTZ := now();
  v_key TEXT := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  v_pay_id UUID;
  v_pay_recipient_id UUID;
  v_pay_amount INTEGER;
  v_pay_date DATE;
  v_pay_paid_at TIMESTAMPTZ;
  v_pay_updated_at TIMESTAMPTZ;
  v_pay_receipt TEXT;
  v_pay_notes TEXT;
BEGIN
  PERFORM public._assert_super_admin();

  IF p_recipient_id IS NULL THEN
    RAISE EXCEPTION 'Recipient ID is required' USING ERRCODE = '22023';
  END IF;
  IF p_amount IS NULL OR p_amount < 1 OR p_amount > 1000000 THEN
    RAISE EXCEPTION 'Payment amount must be a whole number between 1 and 1,000,000 RM'
      USING ERRCODE = '22023';
  END IF;
  IF p_payment_date IS NULL OR p_payment_date < DATE '2000-01-01' OR p_payment_date > (CURRENT_DATE + 1) THEN
    RAISE EXCEPTION 'Payment date must be between 2000-01-01 and today'
      USING ERRCODE = '22023';
  END IF;

  -- Lock parent recipient row to serialize concurrent payment mutations
  SELECT r.loan_amount
  INTO v_loan_amount
  FROM public.study_loan_recipients r
  WHERE r.id = p_recipient_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recipient not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_key IS NOT NULL THEN
    INSERT INTO public.study_loan_payments (
      recipient_id,
      amount,
      payment_date,
      paid_at,
      updated_at,
      payment_month,
      receipt_path,
      notes,
      idempotency_key
    )
    VALUES (
      p_recipient_id,
      p_amount,
      p_payment_date,
      v_now,
      v_now,
      NULL,
      NULLIF(trim(COALESCE(p_receipt_path, '')), ''),
      NULLIF(trim(COALESCE(p_notes, '')), ''),
      v_key
    )
    ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
    RETURNING
      study_loan_payments.id,
      study_loan_payments.recipient_id,
      study_loan_payments.amount,
      study_loan_payments.payment_date,
      study_loan_payments.paid_at,
      study_loan_payments.updated_at,
      study_loan_payments.receipt_path,
      study_loan_payments.notes
    INTO
      v_pay_id,
      v_pay_recipient_id,
      v_pay_amount,
      v_pay_date,
      v_pay_paid_at,
      v_pay_updated_at,
      v_pay_receipt,
      v_pay_notes;

    IF v_pay_id IS NULL THEN
      SELECT
        p.id,
        p.recipient_id,
        p.amount,
        p.payment_date,
        p.paid_at,
        p.updated_at,
        p.receipt_path,
        p.notes
      INTO
        v_pay_id,
        v_pay_recipient_id,
        v_pay_amount,
        v_pay_date,
        v_pay_paid_at,
        v_pay_updated_at,
        v_pay_receipt,
        v_pay_notes
      FROM public.study_loan_payments p
      WHERE p.idempotency_key = v_key;

      IF v_pay_recipient_id IS DISTINCT FROM p_recipient_id THEN
        RAISE EXCEPTION 'Idempotency key belongs to a different recipient'
          USING ERRCODE = '23505';
      END IF;
    END IF;
  ELSE
    INSERT INTO public.study_loan_payments (
      recipient_id,
      amount,
      payment_date,
      paid_at,
      updated_at,
      payment_month,
      receipt_path,
      notes
    )
    VALUES (
      p_recipient_id,
      p_amount,
      p_payment_date,
      v_now,
      v_now,
      NULL,
      NULLIF(trim(COALESCE(p_receipt_path, '')), ''),
      NULLIF(trim(COALESCE(p_notes, '')), '')
    )
    RETURNING
      study_loan_payments.id,
      study_loan_payments.recipient_id,
      study_loan_payments.amount,
      study_loan_payments.payment_date,
      study_loan_payments.paid_at,
      study_loan_payments.updated_at,
      study_loan_payments.receipt_path,
      study_loan_payments.notes
    INTO
      v_pay_id,
      v_pay_recipient_id,
      v_pay_amount,
      v_pay_date,
      v_pay_paid_at,
      v_pay_updated_at,
      v_pay_receipt,
      v_pay_notes;
  END IF;

  SELECT COALESCE(SUM(p.amount), 0)::INTEGER
  INTO v_total_paid
  FROM public.study_loan_payments p
  WHERE p.recipient_id = p_recipient_id;

  v_status := CASE WHEN v_total_paid >= v_loan_amount THEN 'completed' ELSE 'active' END;

  UPDATE public.study_loan_recipients
  SET
    total_paid = v_total_paid,
    status = v_status,
    updated_at = v_now
  WHERE id = p_recipient_id;

  RETURN QUERY SELECT
    v_pay_id,
    v_pay_recipient_id,
    v_pay_amount,
    v_pay_date,
    v_pay_paid_at,
    v_pay_updated_at,
    v_pay_receipt,
    v_pay_notes,
    v_total_paid,
    v_status,
    v_now;
END;
$$;

-- -----------------------------------------------------------------------------
-- 5) Atomic write RPC: update_loan_payment
--    Updates payment_date & amount (preserving receipt_path) and recalculates
--    parent recipient total_paid & status atomically.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_loan_payment(
  p_payment_id UUID,
  p_payment_date DATE,
  p_amount INTEGER
)
RETURNS TABLE (
  payment_id UUID,
  recipient_id UUID,
  amount INTEGER,
  payment_date DATE,
  paid_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  receipt_path TEXT,
  notes TEXT,
  recipient_total_paid INTEGER,
  recipient_status TEXT,
  recipient_updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_recipient_id UUID;
  v_loan_amount INTEGER;
  v_total_paid INTEGER;
  v_status TEXT;
  v_now TIMESTAMPTZ := now();
  v_pay_id UUID;
  v_pay_amount INTEGER;
  v_pay_date DATE;
  v_pay_paid_at TIMESTAMPTZ;
  v_pay_updated_at TIMESTAMPTZ;
  v_pay_receipt TEXT;
  v_pay_notes TEXT;
BEGIN
  PERFORM public._assert_super_admin();

  IF p_payment_id IS NULL THEN
    RAISE EXCEPTION 'Payment ID is required' USING ERRCODE = '22023';
  END IF;
  IF p_amount IS NULL OR p_amount < 1 OR p_amount > 1000000 THEN
    RAISE EXCEPTION 'Payment amount must be a whole number between 1 and 1,000,000 RM'
      USING ERRCODE = '22023';
  END IF;
  IF p_payment_date IS NULL OR p_payment_date < DATE '2000-01-01' OR p_payment_date > (CURRENT_DATE + 1) THEN
    RAISE EXCEPTION 'Payment date must be between 2000-01-01 and today'
      USING ERRCODE = '22023';
  END IF;

  SELECT p.recipient_id
  INTO v_recipient_id
  FROM public.study_loan_payments p
  WHERE p.id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT r.loan_amount
  INTO v_loan_amount
  FROM public.study_loan_recipients r
  WHERE r.id = v_recipient_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recipient not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.study_loan_payments
  SET
    payment_date = p_payment_date,
    amount = p_amount,
    updated_at = v_now
  WHERE id = p_payment_id
  RETURNING
    study_loan_payments.id,
    study_loan_payments.amount,
    study_loan_payments.payment_date,
    study_loan_payments.paid_at,
    study_loan_payments.updated_at,
    study_loan_payments.receipt_path,
    study_loan_payments.notes
  INTO
    v_pay_id,
    v_pay_amount,
    v_pay_date,
    v_pay_paid_at,
    v_pay_updated_at,
    v_pay_receipt,
    v_pay_notes;

  SELECT COALESCE(SUM(p.amount), 0)::INTEGER
  INTO v_total_paid
  FROM public.study_loan_payments p
  WHERE p.recipient_id = v_recipient_id;

  v_status := CASE WHEN v_total_paid >= v_loan_amount THEN 'completed' ELSE 'active' END;

  UPDATE public.study_loan_recipients
  SET
    total_paid = v_total_paid,
    status = v_status,
    updated_at = v_now
  WHERE id = v_recipient_id;

  RETURN QUERY SELECT
    v_pay_id,
    v_recipient_id,
    v_pay_amount,
    v_pay_date,
    v_pay_paid_at,
    v_pay_updated_at,
    v_pay_receipt,
    v_pay_notes,
    v_total_paid,
    v_status,
    v_now;
END;
$$;

-- -----------------------------------------------------------------------------
-- 6) Atomic write RPC: delete_loan_payment
--    Deletes payment & recalculates parent recipient total_paid & status.
--    Returns receipt_path so caller can remove Storage file AFTER commit.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_loan_payment(
  p_payment_id UUID
)
RETURNS TABLE (
  payment_id UUID,
  recipient_id UUID,
  amount INTEGER,
  payment_date DATE,
  paid_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  receipt_path TEXT,
  notes TEXT,
  recipient_total_paid INTEGER,
  recipient_status TEXT,
  recipient_updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_recipient_id UUID;
  v_loan_amount INTEGER;
  v_total_paid INTEGER;
  v_status TEXT;
  v_now TIMESTAMPTZ := now();
  v_pay_id UUID;
  v_pay_amount INTEGER;
  v_pay_date DATE;
  v_pay_paid_at TIMESTAMPTZ;
  v_pay_updated_at TIMESTAMPTZ;
  v_pay_receipt TEXT;
  v_pay_notes TEXT;
BEGIN
  PERFORM public._assert_super_admin();

  IF p_payment_id IS NULL THEN
    RAISE EXCEPTION 'Payment ID is required' USING ERRCODE = '22023';
  END IF;

  SELECT
    p.id,
    p.recipient_id,
    p.amount,
    p.payment_date,
    p.paid_at,
    p.updated_at,
    p.receipt_path,
    p.notes
  INTO
    v_pay_id,
    v_recipient_id,
    v_pay_amount,
    v_pay_date,
    v_pay_paid_at,
    v_pay_updated_at,
    v_pay_receipt,
    v_pay_notes
  FROM public.study_loan_payments p
  WHERE p.id = p_payment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT r.loan_amount
  INTO v_loan_amount
  FROM public.study_loan_recipients r
  WHERE r.id = v_recipient_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recipient not found' USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM public.study_loan_payments
  WHERE id = p_payment_id;

  SELECT COALESCE(SUM(p.amount), 0)::INTEGER
  INTO v_total_paid
  FROM public.study_loan_payments p
  WHERE p.recipient_id = v_recipient_id;

  v_status := CASE WHEN v_total_paid >= v_loan_amount THEN 'completed' ELSE 'active' END;

  UPDATE public.study_loan_recipients
  SET
    total_paid = v_total_paid,
    status = v_status,
    updated_at = v_now
  WHERE id = v_recipient_id;

  RETURN QUERY SELECT
    v_pay_id,
    v_recipient_id,
    v_pay_amount,
    v_pay_date,
    v_pay_paid_at,
    v_pay_updated_at,
    v_pay_receipt,
    v_pay_notes,
    v_total_paid,
    v_status,
    v_now;
END;
$$;

-- -----------------------------------------------------------------------------
-- 7) Indexed read RPC: get_monthly_loan_payment_summary
--    Aggregates dated study_loan_payments for a year/month with per-association
--    breakdown, 12-month yearly strip, and excluded undated / opening-balance
--    metadata.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_monthly_loan_payment_summary(
  p_year INTEGER,
  p_month INTEGER,
  p_association TEXT DEFAULT NULL,
  p_include_opening_balances BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_year_start DATE;
  v_year_end DATE;
  v_month_start DATE;
  v_month_end DATE;
  v_assoc_filter TEXT := NULLIF(trim(COALESCE(p_association, '')), '');
  v_total_collected BIGINT := 0;
  v_payment_count INTEGER := 0;
  v_student_count INTEGER := 0;
  v_by_association JSONB := '[]'::jsonb;
  v_yearly_months JSONB := '[]'::jsonb;
  v_excl_ob_count INTEGER := 0;
  v_excl_ob_amount BIGINT := 0;
  v_undated_count INTEGER := 0;
  v_undated_amount BIGINT := 0;
  v_available_years JSONB := '[]'::jsonb;
BEGIN
  PERFORM public._assert_super_admin();

  IF p_year IS NULL OR p_year < 2000 OR p_year > 2100 THEN
    RAISE EXCEPTION 'Year must be between 2000 and 2100' USING ERRCODE = '22023';
  END IF;
  IF p_month IS NULL OR p_month < 1 OR p_month > 12 THEN
    RAISE EXCEPTION 'Month must be between 1 and 12' USING ERRCODE = '22023';
  END IF;

  v_year_start := make_date(p_year, 1, 1);
  v_year_end := make_date(p_year + 1, 1, 1);
  v_month_start := make_date(p_year, p_month, 1);
  v_month_end := (v_month_start + INTERVAL '1 month')::DATE;

  -- Selected month KPI totals
  SELECT
    COALESCE(SUM(p.amount), 0),
    COUNT(*)::INTEGER,
    COUNT(DISTINCT p.recipient_id)::INTEGER
  INTO v_total_collected, v_payment_count, v_student_count
  FROM public.study_loan_payments p
  JOIN public.study_loan_recipients r ON r.id = p.recipient_id
  WHERE p.payment_date IS NOT NULL
    AND p.payment_date >= v_month_start
    AND p.payment_date < v_month_end
    AND (v_assoc_filter IS NULL OR COALESCE(NULLIF(trim(r.association), ''), 'Unknown') = v_assoc_filter)
    AND (p_include_opening_balances OR COALESCE(p.notes, '') NOT ILIKE 'Opening balance%');

  -- Per-association breakdown for selected month
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'association', agg.association,
        'total_collected', agg.total_collected,
        'payment_count', agg.payment_count,
        'student_count', agg.student_count,
        'share_pct', CASE
          WHEN v_total_collected > 0
            THEN ROUND((agg.total_collected::NUMERIC / v_total_collected::NUMERIC) * 100, 2)
          ELSE 0
        END
      )
      ORDER BY agg.total_collected DESC, agg.association ASC
    ),
    '[]'::jsonb
  )
  INTO v_by_association
  FROM (
    SELECT
      COALESCE(NULLIF(trim(r.association), ''), 'Unknown') AS association,
      COALESCE(SUM(p.amount), 0)::BIGINT AS total_collected,
      COUNT(*)::INTEGER AS payment_count,
      COUNT(DISTINCT p.recipient_id)::INTEGER AS student_count
    FROM public.study_loan_payments p
    JOIN public.study_loan_recipients r ON r.id = p.recipient_id
    WHERE p.payment_date IS NOT NULL
      AND p.payment_date >= v_month_start
      AND p.payment_date < v_month_end
      AND (v_assoc_filter IS NULL OR COALESCE(NULLIF(trim(r.association), ''), 'Unknown') = v_assoc_filter)
      AND (p_include_opening_balances OR COALESCE(p.notes, '') NOT ILIKE 'Opening balance%')
    GROUP BY 1
  ) agg;

  -- 12-month yearly collection overview for p_year
  SELECT jsonb_agg(
    jsonb_build_object(
      'month', gs.m,
      'total_collected', COALESCE(yr.total_collected, 0),
      'payment_count', COALESCE(yr.payment_count, 0)
    )
    ORDER BY gs.m ASC
  )
  INTO v_yearly_months
  FROM generate_series(1, 12) AS gs(m)
  LEFT JOIN (
    SELECT
      EXTRACT(MONTH FROM p.payment_date)::INTEGER AS m,
      COALESCE(SUM(p.amount), 0)::BIGINT AS total_collected,
      COUNT(*)::INTEGER AS payment_count
    FROM public.study_loan_payments p
    JOIN public.study_loan_recipients r ON r.id = p.recipient_id
    WHERE p.payment_date IS NOT NULL
      AND p.payment_date >= v_year_start
      AND p.payment_date < v_year_end
      AND (v_assoc_filter IS NULL OR COALESCE(NULLIF(trim(r.association), ''), 'Unknown') = v_assoc_filter)
      AND (p_include_opening_balances OR COALESCE(p.notes, '') NOT ILIKE 'Opening balance%')
    GROUP BY 1
  ) yr ON yr.m = gs.m;

  -- Excluded opening balances in selected month (only populated when excluded)
  IF NOT p_include_opening_balances THEN
    SELECT
      COUNT(*)::INTEGER,
      COALESCE(SUM(p.amount), 0)::BIGINT
    INTO v_excl_ob_count, v_excl_ob_amount
    FROM public.study_loan_payments p
    JOIN public.study_loan_recipients r ON r.id = p.recipient_id
    WHERE p.payment_date IS NOT NULL
      AND p.payment_date >= v_month_start
      AND p.payment_date < v_month_end
      AND (v_assoc_filter IS NULL OR COALESCE(NULLIF(trim(r.association), ''), 'Unknown') = v_assoc_filter)
      AND COALESCE(p.notes, '') ILIKE 'Opening balance%';
  END IF;

  -- Undated payments in scope (payment_date IS NULL)
  SELECT
    COUNT(*)::INTEGER,
    COALESCE(SUM(p.amount), 0)::BIGINT
  INTO v_undated_count, v_undated_amount
  FROM public.study_loan_payments p
  JOIN public.study_loan_recipients r ON r.id = p.recipient_id
  WHERE p.payment_date IS NULL
    AND (v_assoc_filter IS NULL OR COALESCE(NULLIF(trim(r.association), ''), 'Unknown') = v_assoc_filter)
    AND (p_include_opening_balances OR COALESCE(p.notes, '') NOT ILIKE 'Opening balance%');

  -- Distinct years that have dated payments (+ requested year & current year)
  SELECT COALESCE(
    jsonb_agg(y ORDER BY y DESC),
    jsonb_build_array(p_year)
  )
  INTO v_available_years
  FROM (
    SELECT DISTINCT EXTRACT(YEAR FROM p.payment_date)::INTEGER AS y
    FROM public.study_loan_payments p
    WHERE p.payment_date IS NOT NULL
    UNION
    SELECT p_year
    UNION
    SELECT EXTRACT(YEAR FROM CURRENT_DATE)::INTEGER
  ) yrs;

  RETURN jsonb_build_object(
    'year', p_year,
    'month', p_month,
    'total_collected', v_total_collected,
    'payment_count', v_payment_count,
    'student_count', v_student_count,
    'by_association', v_by_association,
    'yearly_months', v_yearly_months,
    'excluded_opening_balance_count', v_excl_ob_count,
    'excluded_opening_balance_amount', v_excl_ob_amount,
    'undated_payment_count', v_undated_count,
    'undated_payment_amount', v_undated_amount,
    'available_years', v_available_years
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 8) Indexed bounded read RPC: get_monthly_loan_payments
--    Returns paginated itemized dated payments for selected month & association.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_monthly_loan_payments(
  p_year INTEGER,
  p_month INTEGER,
  p_association TEXT DEFAULT NULL,
  p_include_opening_balances BOOLEAN DEFAULT false,
  p_limit INTEGER DEFAULT 50,
  p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
  payment_id UUID,
  recipient_id UUID,
  payment_date DATE,
  paid_at TIMESTAMPTZ,
  amount INTEGER,
  receipt_path TEXT,
  notes TEXT,
  is_opening_balance BOOLEAN,
  full_name_en TEXT,
  full_name_zh TEXT,
  association TEXT,
  total_count BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_month_start DATE;
  v_month_end DATE;
  v_assoc_filter TEXT := NULLIF(trim(COALESCE(p_association, '')), '');
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
  v_offset INTEGER := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
  PERFORM public._assert_super_admin();

  IF p_year IS NULL OR p_year < 2000 OR p_year > 2100 THEN
    RAISE EXCEPTION 'Year must be between 2000 and 2100' USING ERRCODE = '22023';
  END IF;
  IF p_month IS NULL OR p_month < 1 OR p_month > 12 THEN
    RAISE EXCEPTION 'Month must be between 1 and 12' USING ERRCODE = '22023';
  END IF;

  v_month_start := make_date(p_year, p_month, 1);
  v_month_end := (v_month_start + INTERVAL '1 month')::DATE;

  RETURN QUERY
  SELECT
    p.id AS payment_id,
    p.recipient_id,
    p.payment_date,
    p.paid_at,
    p.amount,
    p.receipt_path,
    p.notes,
    (COALESCE(p.notes, '') ILIKE 'Opening balance%') AS is_opening_balance,
    COALESCE(NULLIF(trim(r.full_name_en), ''), 'Unknown') AS full_name_en,
    r.full_name_zh,
    COALESCE(NULLIF(trim(r.association), ''), 'Unknown') AS association,
    COUNT(*) OVER() AS total_count
  FROM public.study_loan_payments p
  JOIN public.study_loan_recipients r ON r.id = p.recipient_id
  WHERE p.payment_date IS NOT NULL
    AND p.payment_date >= v_month_start
    AND p.payment_date < v_month_end
    AND (v_assoc_filter IS NULL OR COALESCE(NULLIF(trim(r.association), ''), 'Unknown') = v_assoc_filter)
    AND (p_include_opening_balances OR COALESCE(p.notes, '') NOT ILIKE 'Opening balance%')
  ORDER BY p.payment_date DESC, p.paid_at DESC, p.id DESC
  LIMIT v_limit
  OFFSET v_offset;
END;
$$;

-- -----------------------------------------------------------------------------
-- 9) Execute grants (authenticated & service_role; super_admin verified inside)
-- -----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.record_loan_payment(UUID, INTEGER, DATE, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_loan_payment(UUID, INTEGER, DATE, TEXT, TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_loan_payment(UUID, DATE, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_loan_payment(UUID, DATE, INTEGER) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.delete_loan_payment(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_loan_payment(UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_monthly_loan_payment_summary(INTEGER, INTEGER, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_monthly_loan_payment_summary(INTEGER, INTEGER, TEXT, BOOLEAN) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_monthly_loan_payments(INTEGER, INTEGER, TEXT, BOOLEAN, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_monthly_loan_payments(INTEGER, INTEGER, TEXT, BOOLEAN, INTEGER, INTEGER) TO authenticated, service_role;

-- Refresh PostgREST schema cache immediately so RPCs and new columns are visible
NOTIFY pgrst, 'reload schema';
