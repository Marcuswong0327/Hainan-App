# TRD: Loan Analytics Monthly Summary, Date-Tracked Billing & Recipient Search

---

## 1. Document Control

| Field | Value |
|---|---|
| **System / Feature** | Loan Analytics Monthly Summary, Date-Tracked Billing & Recipient Search |
| **Document Status** | `Draft` |
| **Author(s)** | Antigravity / Engineering Team |
| **Reviewers** | Marcus Wong (Product / Tech Lead) |
| **Linked PRD** | [`docs/prd-loan-analytics-billing-search.md`](./prd-loan-analytics-billing-search.md) |
| **Related Docs** | [`AGENTS.md`](../AGENTS.md), [`docs/SUPABASE_SETUP.md`](./SUPABASE_SETUP.md), [`database/migrations/20250402140000_recipient_chinese_name_payment_date.sql`](../database/migrations/20250402140000_recipient_chinese_name_payment_date.sql), [`database/migrations/20260416140000_study_loan_recipients_v2_and_guarantors.sql`](../database/migrations/20260416140000_study_loan_recipients_v2_and_guarantors.sql) |
| **Detected Stack** | React 18.2 + TypeScript 5.2 + Vite 5.0 + Tailwind CSS 3.3.5 + Radix UI (`@radix-ui/react-select` 2.0, `@radix-ui/react-dialog` 1.1) + `@supabase/supabase-js` 2.99 / Supabase PostgreSQL + PostgREST + PL/pgSQL RPCs + Supabase Storage (`study-loan-documents`) |
| **Last Updated** | 2026-12-17 |

---

## 2. Context, Goals & Technical Constraints

### 2.1 Technical Summary
This specification covers four coordinated changes across the Supabase PostgreSQL schema/RPC layer and the React frontend:
1. **Tailwind v3 `SelectContent` Scroll Fix:** Fix [`frontend/src/ui/select.tsx`](../frontend/src/ui/select.tsx) (which currently uses invalid Tailwind v4 `max-h-(--radix-select-content-available-height)` syntax ignored by Tailwind v3.3.5) and apply an explicit viewport-bounded height cap to **Filter by association** in [`frontend/src/components/LoanRecipientsStatsPage.tsx`](../frontend/src/components/LoanRecipientsStatsPage.tsx).
2. **Monthly Summary Analytics RPCs & UI:** Add Postgres read RPCs (`get_monthly_loan_payment_summary` and `get_monthly_loan_payments`) backed by a partial composite index on `study_loan_payments (payment_date, recipient_id) WHERE payment_date IS NOT NULL`, powering a new **Overall | Monthly summary** view inside `LoanRecipientsStatsPage.tsx` with 12-month yearly trend bars, per-association breakdown, opening-balance toggle, excluded-row metadata, TSV export, and direct navigation to a student's `RecordLoanPaymentsPage`.
3. **Atomic Date-Tracked Billing Mutations:** Replace multi-step client-side payment writes and `syncRecipientTotals()` in [`frontend/src/components/RecordLoanPaymentsPage.tsx`](../frontend/src/components/RecordLoanPaymentsPage.tsx) with atomic PL/pgSQL RPCs (`record_loan_payment`, `update_loan_payment`, `delete_loan_payment`), adding in-place **Edit date / amount** support, `idempotency_key` deduplication, `updated_at` tracking, and explicit undated-row badges.
4. **Loan Recipients Search Bar & Popup Navigation:** Add a dedicated `RecipientSearchDialog` triggered from a search bar on the **Loan Recipients** tab in [`frontend/src/components/SuperAdminDashboard.tsx`](../frontend/src/components/SuperAdminDashboard.tsx), performing normalized, dash-insensitive live matching across EN/ZH name, phone, association, and university with one-click **View / Edit** and **Payments** navigation.

### 2.2 Key Architectural Decisions & Trade-offs

| Decision | Chosen Option | Alternatives Considered | Rationale |
|---|---|---|---|
| **Monthly aggregation location** | Server-side PL/pgSQL read RPCs (`get_monthly_loan_payment_summary`, `get_monthly_loan_payments`) | Fetch all `study_loan_payments` to browser and aggregate in JS | Prevents unbounded payload growth, avoids `SELECT *`, enforces `super_admin` check server-side, and uses Postgres partial index scans cleanly. Local fallback mirrors logic when Supabase is unconfigured. |
| **Payment mutation atomicity** | Single-transaction PL/pgSQL RPCs (`record_loan_payment`, `update_loan_payment`, `delete_loan_payment`) with `FOR UPDATE` row lock on `study_loan_recipients` | Sequential PostgREST `insert/update/delete` + client `syncRecipientTotals()` | Required by [`AGENTS.md`](../AGENTS.md) §1.1–1.2. Eliminates lost updates, partial writes, and stale `total_paid`/`status` under concurrent edits or flaky networks. |
| **Opening-balance classification** | Identify opening balances via `COALESCE(notes, '') ILIKE 'Opening balance%'` (matching existing `SuperAdminDashboard.tsx` insert) without mutating existing rows | Add boolean column + risky backfill on legacy rows | Zero-risk backward compatibility with all existing production rows while allowing optional future explicit flag if needed. |
| **Recipient search execution** | Client-side live filter over already-loaded `loanRecipients` in `SuperAdminDashboard` (capped at 50 rendered rows) | Server-side Postgres `pg_trgm` RPC on every keystroke | Roster is currently ~81 recipients (and already loaded on the Loan Recipients tab). Client-side filtering gives `< 5ms` zero-network-latency responsiveness, works seamlessly with Chinese + dash-stripped phone matching, and adds zero extra DB read load. Can seamlessly swap to a `pg_trgm` RPC if roster exceeds 1,000+ rows. |
| **`SelectContent` scroll fix** | Fix root cause in shared `frontend/src/ui/select.tsx` (`max-h-[min(24rem,var(--radix-select-content-available-height))]`) + explicit `position="popper"` on `LoanRecipientsStatsPage` | Patch only `LoanRecipientsStatsPage.tsx` | Fixes the Tailwind v3 vs v4 syntax bug globally so every dropdown in the app becomes viewport-safe and scrollable. |

### 2.3 Hard Constraints
- **Transaction & connection hygiene (`AGENTS.md` §1.3):** Zero external network I/O (specifically Supabase Storage receipt upload/removal) inside Postgres transactions. Upload receipt *before* `record_loan_payment` (clean up orphaned file on RPC failure); remove receipt *after* `delete_loan_payment` commits.
- **No `SELECT *` & bounded queries (`AGENTS.md` §2.1):** All new/modified Supabase queries select explicit columns and bound result rows (`LIMIT` / pagination).
- **React `useEffect` guardrails (`AGENTS.md` §3):** Derive filtered search lists, breakdowns, and progress percentages during render / `useMemo`; handle user actions in typed event handlers; reset modal form state via `key` or open handler instead of prop-mirroring `useEffect`.
- **Timezone safety (Malaysia `UTC+8`):** `payment_date` is stored as a calendar `DATE` (`YYYY-MM-DD`). Server-side upper bound validation allows `<= (CURRENT_DATE + 1)` so an admin in Malaysia (`UTC+8`) recording a payment at 00:30 local time isn't rejected when Postgres runs in `UTC`.
- **Backward compatibility:** Additive-only database migration; existing localStorage demo mode continues working when `isSupabaseConfigured()` is `false`.

---

## 3. High-Level Architecture & Sequence Flows

### 3.1 Component Diagram
```mermaid
flowchart LR
  Admin["Super Admin Browser (React + Vite)"]
  Dash["SuperAdminDashboard (Loan Recipients Tab)"]
  Search["RecipientSearchDialog (Live Popup)"]
  Stats["LoanRecipientsStatsPage (Overall + Monthly Summary)"]
  Pay["RecordLoanPaymentsPage (Add / Edit / Delete Payments)"]
  SBAuth["Supabase Auth + profiles.role"]
  SBRPC["Supabase Postgres RPCs (SECURITY DEFINER + FOR UPDATE)"]
  SBDB[("PostgreSQL: study_loan_recipients, study_loan_payments")]
  SBStore[("Supabase Storage: study-loan-documents")]

  Dash -->|"Open Search Popup"| Search
  Search -->|"View / Edit"| Dash
  Search -->|"Payments"| Pay
  Dash -->|"Overall stats"| Stats
  Stats -->|"Jump to Payments"| Pay
  Stats -->|"supabase.rpc(get_monthly_*)"| SBRPC
  Pay -->|"1. Upload / Delete receipt (outside tx)"| SBStore
  Pay -->|"2. supabase.rpc(record/update/delete_loan_payment)"| SBRPC
  SBRPC -->|"Verify super_admin"| SBAuth
  SBRPC -->|"Indexed Read / Atomic Tx"| SBDB
```

### 3.2 Critical Sequence Flows
1. **Monthly Summary Read Path (Synchronous):**
   - Admin switches `LoanRecipientsStatsPage` to **Monthly summary** (or changes year, month, association filter, or "Include opening balances" toggle).
   - Event handler triggers parallel calls to `supabase.rpc('get_monthly_loan_payment_summary', ...)` and `supabase.rpc('get_monthly_loan_payments', ...)` (page 1, limit `50`).
   - Postgres verifies `auth.uid()` has `profiles.role = 'super_admin'` -> scans partial index `idx_study_loan_payments_dated_recipient` for the target year/month -> joins `study_loan_recipients` -> returns KPI totals, 12-month array, per-association breakdown, excluded undated/opening-balance metadata, and bounded itemized payment rows.
2. **Payment Edit Path (Atomic Write):**
   - Admin clicks **Edit** on a payment row in `RecordLoanPaymentsPage` -> Edit Payment Dialog opens initialized with `payment_date` and `amount`.
   - Client validates date (`2000-01-01`..today local) and amount (`1..1,000,000` integer), plus confirms if new total exceeds `loan_amount`.
   - Client invokes `supabase.rpc('update_loan_payment', { p_payment_id, p_payment_date, p_amount })`.
   - Inside a single Postgres transaction: verify `super_admin` -> lock `study_loan_payments` row -> lock parent `study_loan_recipients` row `FOR UPDATE` -> `UPDATE study_loan_payments SET payment_date = ..., amount = ..., updated_at = now()` -> recompute `SUM(amount)` -> `UPDATE study_loan_recipients SET total_paid = ..., status = ..., updated_at = now()` -> commit and return updated payment + recipient totals.
   - Client updates local payment list and calls `onTotalsUpdated(updatedRecipient)` so `SuperAdminDashboard` stays in sync without full reload.
3. **Payment Create / Delete Path (External I/O Outside Transaction):**
   - **Create:** Upload optional receipt to `study-loan-documents` *first* -> generate stable `idempotency_key` (UUID per submit attempt) -> call `supabase.rpc('record_loan_payment', ...)` -> if RPC fails, delete uploaded Storage object as compensating cleanup.
   - **Delete:** Confirm typed `DELETE` -> call `supabase.rpc('delete_loan_payment', { p_payment_id })` returning `receipt_path` + updated recipient totals -> *after* DB commit succeeds, remove `receipt_path` from `study-loan-documents` (best-effort; DB consistency never blocks on Storage).

---

## 4. Data Model & Migration Plan

### 4.1 Schema / Storage Changes

All database changes ship in a single additive migration: `database/migrations/20261217100000_loan_analytics_billing_rpcs_and_indexes.sql`.

| Entity / Table | Action | Key Fields & Types | Constraints / Keys / Relations |
|---|---|---|---|
| `public.study_loan_payments` | `Alter` | `idempotency_key TEXT`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()` | Partial unique index `uq_study_loan_payments_idempotency_key` (`WHERE idempotency_key IS NOT NULL`); existing FK `recipient_id -> study_loan_recipients(id) ON DELETE CASCADE` |
| `public.study_loan_recipients` | `Unchanged` | Existing `id`, `association`, `full_name_en`, `full_name_zh`, `phone_number`, `university`, `loan_amount`, `total_paid`, `status`, `updated_at` | Locked via `FOR UPDATE` during payment RPCs |

```sql
-- 1) Additive columns on study_loan_payments (expand-safe)
ALTER TABLE public.study_loan_payments
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

ALTER TABLE public.study_loan_payments
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Backfill updated_at for existing rows from paid_at where available
UPDATE public.study_loan_payments
SET updated_at = COALESCE(paid_at, now())
WHERE updated_at IS NULL;

-- 2) Indexes (see §5.2 for trade-off justification)
CREATE UNIQUE INDEX IF NOT EXISTS uq_study_loan_payments_idempotency_key
  ON public.study_loan_payments (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_study_loan_payments_dated_recipient
  ON public.study_loan_payments (payment_date, recipient_id)
  WHERE payment_date IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_study_loan_payments_recipient_date
  ON public.study_loan_payments (recipient_id, payment_date DESC NULLS LAST, paid_at DESC);
```

### 4.2 Enums, Identifiers & Ordering
- **Recipient `status`:** `'active' | 'completed'` (checked by existing `CHECK (status IN ('active', 'completed'))`). Recomputed deterministically inside payment RPCs as `CASE WHEN v_total_paid >= v_loan_amount THEN 'completed' ELSE 'active' END`.
- **ID Generation:** `gen_random_uuid()` (PostgreSQL UUIDv4, matching all existing tables). `idempotency_key` generated via `crypto.randomUUID()` on the client per payment form submission attempt (reset only after a successful save or explicit form clear).
- **Ledger Ordering:** Monthly payment ledger sorts by `payment_date DESC, paid_at DESC, id DESC` (deterministic tie-breaking for pagination). Per-association breakdown sorts by `total_collected DESC, association ASC`.

### 4.3 Migration & Rollback Strategy
- **Expand/Contract safety:** Strictly additive. No existing column is dropped, renamed, or altered to `NOT NULL` without a default. Older frontend bundles continue working without interruption during deploy.
- **Backfill plan:** Lightweight `updated_at` backfill only touches NULL rows (already guarded by `DEFAULT now()` on `ADD COLUMN`). Existing `payment_date` values are **not** artificially overwritten so truly undated rows remain transparently flagged to admins.
- **Rollback plan:** If needed, frontend can be rolled back immediately on Netlify without reversing the DB migration. Unused RPC functions and indexes are harmless, or can be dropped via a forward-fix migration (`DROP FUNCTION IF EXISTS ...; DROP INDEX IF EXISTS ...;`).

---

## 5. Data Indexing & Query Performance

### 5.1 Critical Query & Access-Pattern Inventory

| Query / Operation | Table(s) | Filter / Key Condition | Sort Order | Pagination | Est. Volume / Growth | Target Index |
|---|---|---|---|---|---|---|
| Yearly 12-month & monthly association summary (`get_monthly_loan_payment_summary`) | `study_loan_payments` JOIN `study_loan_recipients` | `payment_date >= make_date(p_year, 1, 1) AND payment_date < make_date(p_year + 1, 1, 1)` + optional `association = p_association` + optional opening-balance exclusion | Group by month & association; sort associations `total_collected DESC` | Bounded output (12 months + <= 100 associations) | 500 -> 100k payment rows | `idx_study_loan_payments_dated_recipient` |
| Monthly itemized payment ledger (`get_monthly_loan_payments`) | `study_loan_payments` JOIN `study_loan_recipients` | `payment_date >= p_month_start AND payment_date < p_month_end` + optional `association` + optional opening-balance exclusion | `payment_date DESC, paid_at DESC, id DESC` | Bounded offset/limit (`p_limit` capped `<= 100`) | 500 -> 100k payment rows | `idx_study_loan_payments_dated_recipient` |
| Per-student payment history (`RecordLoanPaymentsPage`) | `study_loan_payments` | `recipient_id = $1` | `payment_date DESC NULLS LAST, paid_at DESC` | Bounded `.limit(200)` (a student has ~10–60 payments) | 10–100 rows/student | `idx_study_loan_payments_recipient_date` |
| Idempotent payment insert (`record_loan_payment`) | `study_loan_payments` | `idempotency_key = p_idempotency_key` | N/A | Single row | 1 row | `uq_study_loan_payments_idempotency_key` |
| Payment recalculation inside write RPC | `study_loan_payments` | `recipient_id = v_recipient_id` | None (`SUM(amount)`) | Aggregate | 10–100 rows/student | `idx_study_loan_payments_recipient_date` |

### 5.2 Index Design & Read/Write Trade-off

| Index Name | Entity | Native PostgreSQL Definition | Type | Justification & Write Overhead |
|---|---|---|---|---|
| `idx_study_loan_payments_dated_recipient` | `study_loan_payments` | `CREATE INDEX IF NOT EXISTS idx_study_loan_payments_dated_recipient ON public.study_loan_payments (payment_date, recipient_id) WHERE payment_date IS NOT NULL;` | Partial Composite | Supports both yearly and single-month range scans on `payment_date`, provides `recipient_id` for join without unnecessary heap lookups on undated rows. Low write overhead (payments are low-frequency admin writes). |
| `idx_study_loan_payments_recipient_date` | `study_loan_payments` | `CREATE INDEX IF NOT EXISTS idx_study_loan_payments_recipient_date ON public.study_loan_payments (recipient_id, payment_date DESC NULLS LAST, paid_at DESC);` | Composite | Equality on `recipient_id` first, sort columns second. Eliminates in-memory sorts in `RecordLoanPaymentsPage` and accelerates `SUM(amount)` inside payment RPCs. Supersedes standalone `idx_study_loan_payments_recipient` (which may remain or be dropped in a later cleanup). |
| `uq_study_loan_payments_idempotency_key` | `study_loan_payments` | `CREATE UNIQUE INDEX IF NOT EXISTS uq_study_loan_payments_idempotency_key ON public.study_loan_payments (idempotency_key) WHERE idempotency_key IS NOT NULL;` | Partial Unique | Enforces idempotency for new payments while keeping legacy NULL rows unaffected and zero overhead for NULL entries. |

- **Rejected / Avoided Indexes:**
  - **Standalone index on `study_loan_payments(notes)`:** Avoided — `notes` is free text mostly NULL; opening-balance filtering happens *after* narrowing by `payment_date` range (a tiny subset per year/month).
  - **Standalone index on `study_loan_payments(payment_month)`:** Avoided — unused legacy column (`null` on all new inserts).
  - **Trigram (`pg_trgm`) GIN indexes on `study_loan_recipients` (`full_name_en`, `full_name_zh`, `phone_number`, `association`, `university`):** Intentionally deferred — roster is ~81 rows (~50–500 projected) and already fetched in `SuperAdminDashboard`, so adding 5 GIN indexes would pay write overhead with zero query gain today. Revisit if roster exceeds 1,000+ rows.

### 5.3 Query-Plan & Cost Verification
Run the following `EXPLAIN (ANALYZE, BUFFERS)` commands in the Supabase SQL Editor against realistic data before shipping:

```sql
-- 1) Verify yearly/monthly date range scan uses partial composite index
EXPLAIN (ANALYZE, BUFFERS)
SELECT
  date_trunc('month', p.payment_date)::date AS month_start,
  COALESCE(NULLIF(trim(r.association), ''), 'Unknown') AS association,
  SUM(p.amount) AS total_collected,
  COUNT(*) AS payment_count,
  COUNT(DISTINCT p.recipient_id) AS student_count
FROM public.study_loan_payments p
JOIN public.study_loan_recipients r ON r.id = p.recipient_id
WHERE p.payment_date IS NOT NULL
  AND p.payment_date >= DATE '2026-01-01'
  AND p.payment_date < DATE '2027-01-01'
  AND COALESCE(p.notes, '') NOT ILIKE 'Opening balance%'
GROUP BY 1, 2;

-- 2) Verify per-student payment history uses composite recipient+date index without sort spill
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, recipient_id, amount, paid_at, payment_date, receipt_path, notes, updated_at
FROM public.study_loan_payments
WHERE recipient_id = '00000000-0000-0000-0000-000000000000'::uuid
ORDER BY payment_date DESC NULLS LAST, paid_at DESC
LIMIT 200;
```

- **Expected plan / cost:**
  - On realistic datasets (1,000+ payment rows), Query 1 uses `Index Scan` or `Bitmap Index Scan` on `idx_study_loan_payments_dated_recipient` with `Hash Join` / `Nested Loop` to `study_loan_recipients_pkey` (note: on tiny dev tables < ~100 rows, Postgres planner may legitimately choose `Seq Scan` because 1 heap page is cheaper than index + heap; verify with `SET enable_seqscan = off;` or seeded 5,000-row test table).
  - Query 2 uses `Index Scan using idx_study_loan_payments_recipient_date` with zero external disk sort.

### 5.4 Fetch Discipline & N+1 Prevention
- **Narrow projections:**
  - Replace `.select('*')` in `RecordLoanPaymentsPage.tsx` with `.select('id, recipient_id, amount, paid_at, payment_date, receipt_path, notes, updated_at').eq('recipient_id', recipient.id).order('payment_date', { ascending: false, nullsFirst: false }).order('paid_at', { ascending: false }).limit(200)`.
  - Monthly summary RPC returns only aggregated scalars/JSON arrays (never full recipient blobs or guarantor documents).
  - Monthly ledger RPC selects only `payment_id, recipient_id, payment_date, paid_at, amount, receipt_path, notes, is_opening_balance, full_name_en, full_name_zh, association`.
- **Bounded relation depth:** Maximum 1 join level (`study_loan_payments` -> `study_loan_recipients`).
- **Zero N+1 queries:** Zero per-recipient or per-association loops issuing DB queries. Single RPC call returns both 12-month yearly totals, selected-month per-association breakdown, and excluded-row counts.
- **Mandatory bounded pagination:** `get_monthly_loan_payments` enforces `LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100)` and `GREATEST(COALESCE(p_offset, 0), 0)` with a `total_count` window/count so the UI can paginate ("Load more" / Next page) safely.

### 5.5 Atomicity, Concurrency & Locking
- **Multi-write atomicity (`AGENTS.md` §1.1):**
  - `record_loan_payment`, `update_loan_payment`, and `delete_loan_payment` each run inside a single Postgres transaction.
  - Each locks the parent student row first:
    ```sql
    SELECT id, loan_amount
    INTO v_recipient
    FROM public.study_loan_recipients
    WHERE id = v_recipient_id
    FOR UPDATE;
    ```
  - This serializes concurrent payment additions/edits/deletions for the same student, guaranteeing `study_loan_recipients.total_paid` and `status` can never drift from `SUM(study_loan_payments.amount)`.
- **Idempotency (`AGENTS.md` §1.3):**
  - `record_loan_payment` accepts `p_idempotency_key TEXT`. On retry with the same key, `INSERT ... ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING` detects the duplicate and returns the already-committed payment and current totals without double-counting.
- **Explicit error handling:** PL/pgSQL functions never swallow exceptions; any constraint failure rolls back both tables cleanly. Frontend inspects `{ data, error }` on every `supabase.rpc(...)` call.

### 5.6 Connection Pool & Managed/Serverless DB Hygiene
- **Zero external I/O inside transactions:** Supabase Storage `.upload()` happens *before* `record_loan_payment`; Storage `.remove()` happens *after* `delete_loan_payment` commits.
- **Polling hygiene note:** Existing `SuperAdminDashboard.tsx` polls every 5s while mounted on the main dashboard; when navigating into `LoanRecipientsStatsPage` or `RecordLoanPaymentsPage`, those subpages fetch on mount and on explicit user filter/month changes (no aggressive background polling while viewing analytics).

---

## 6. Background Jobs, Queues & Webhooks

`N/A — purely synchronous request/response; no background jobs, queues, or webhooks.`

---

## 7. RBAC, Data Scoping & Security

### 7.1 Permissions & Role Matrix

Roles are defined in `public.profiles.role` (`super_admin`, `sub_admin`, `sub_editor`, `public`) and consumed in [`frontend/src/AuthContext.tsx`](../frontend/src/AuthContext.tsx).

| Capability / RPC | New / Existing | `super_admin` | `sub_admin` | `sub_editor` | `public` |
|---|---|:---:|:---:|:---:|:---:|
| `rpc:get_monthly_loan_payment_summary` | New | Yes | No | No | No |
| `rpc:get_monthly_loan_payments` | New | Yes | No | No | No |
| `rpc:record_loan_payment` | New | Yes | No | No | No |
| `rpc:update_loan_payment` | New | Yes | No | No | No |
| `rpc:delete_loan_payment` | New | Yes | No | No | No |
| UI: `LoanRecipientsStatsPage` (Overall & Monthly) | Modified | Yes | No | No | No |
| UI: `RecipientSearchDialog` (Loan Recipients tab) | New | Yes | No | No | No |

- **Seed / migration requirement:** No new roles needed; relies on existing `profiles.role = 'super_admin'`. Grant `EXECUTE` on the 5 new RPC functions to `authenticated` (and revoke from `anon` / `public`), while enforcing `super_admin` check inside each RPC.
- **Auth & guard wiring:**
  - Frontend: `App.tsx` only renders `SuperAdminDashboard` when `activeRole === 'super_admin'`.
  - Database (defense in depth): Every new `SECURITY DEFINER` RPC pins `SET search_path = public` and calls a shared internal guard:
    ```sql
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
    ```

### 7.2 Row / Document-Level Data Scoping & Ownership
- **Scope rule:** `super_admin` has federation-wide visibility across all associations and recipients (`study_loan_recipients`, `study_loan_payments`). Non-`super_admin` roles (`sub_admin`, `sub_editor`, `public`) and unauthenticated callers are denied at the RPC boundary (`SQLSTATE 42501`).
- **Fail-closed authorization:** Invalid or nonexistent `p_payment_id` / `p_recipient_id` raises a structured not-found error (`SQLSTATE P0002`, `'Payment not found'` / `'Recipient not found'`) without leaking unrelated rows.
- **Existing RLS note:** Current base tables in `docs/SUPABASE_SETUP.md` use permissive `USING (true)` policies for legacy compatibility; tightening base-table RLS across all existing screens is tracked as a separate hardening task, while all new RPCs enforce strict server-side `super_admin` verification immediately.

### 7.3 Security, Privacy & Audit Controls
- **Abuse & privilege-escalation checks:**
  - Strict whitelisted RPC parameters (no mass assignment of `paid_at`, `recipient_id`, or `status` during `update_loan_payment`).
  - Input validation enforced both client-side and server-side inside RPCs:
    - `p_amount`: integer `1 <= p_amount <= 1000000`
    - `p_payment_date`: `DATE '2000-01-01' <= p_payment_date <= (CURRENT_DATE + 1)`
    - `p_year`: `2000 <= p_year <= 2100`, `p_month`: `1 <= p_month <= 12`
    - `p_limit`: clamped to `1..100`, `p_offset >= 0`
  - Receipt URLs remain private in `study-loan-documents` accessed only via short-lived (`3600s`) signed URLs.
- **Injection & XSS prevention:** All SQL uses typed PL/pgSQL parameters (zero dynamic SQL string concatenation). React JSX auto-escapes all student names, associations, universities, and notes. TSV export strips `\t`, `\r`, and `\n` from cell values and prefixes spreadsheet formula-trigger characters (`=`, `+`, `-`, `@`) with a leading single quote (`'`) to prevent CSV/TSV formula injection when pasted into Excel.
- **Audit logging:** `study_loan_payments` preserves original `paid_at` and updates `updated_at = now()` on every edit.

---

## 8. Interface / API Contract

### 8.1 RPC Functions Overview

| Op | RPC Name | Auth & Permission | Data Scoped? | Sync / Async | Description |
|---|---|---|---|---|---|
| `RPC` | `get_monthly_loan_payment_summary` | Authenticated `super_admin` | Federation-wide + optional `p_association` | Sync (`200`) | Returns selected-month KPIs, per-association breakdown, 12-month yearly totals, and excluded undated/opening-balance metadata |
| `RPC` | `get_monthly_loan_payments` | Authenticated `super_admin` | Federation-wide + optional `p_association` | Sync (`200`) | Returns bounded paginated itemized dated payments for selected year/month |
| `RPC` | `record_loan_payment` | Authenticated `super_admin` | Target `p_recipient_id` | Sync (`200`) | Atomically inserts payment (idempotent) + recalculates recipient `total_paid` & `status` |
| `RPC` | `update_loan_payment` | Authenticated `super_admin` | Target `p_payment_id` | Sync (`200`) | Atomically updates `payment_date` & `amount` + recalculates recipient `total_paid` & `status` |
| `RPC` | `delete_loan_payment` | Authenticated `super_admin` | Target `p_payment_id` | Sync (`200`) | Atomically deletes payment + recalculates recipient `total_paid` & `status`, returning `receipt_path` for post-commit Storage cleanup |

### 8.2 Request & Response Schemas (TypeScript + SQL Contracts)

```ts
// 1) get_monthly_loan_payment_summary
export interface MonthlySummaryParams {
  p_year: number;                      // 2000..2100
  p_month: number;                     // 1..12
  p_association: string | null;        // null = all associations
  p_include_opening_balances: boolean; // default false
}

export interface MonthlyAssociationStat {
  association: string;
  total_collected: number;
  payment_count: number;
  student_count: number;
  share_pct: number; // 0..100
}

export interface YearlyMonthStat {
  month: number; // 1..12
  total_collected: number;
  payment_count: number;
}

export interface MonthlySummaryResponse {
  year: number;
  month: number;
  total_collected: number;
  payment_count: number;
  student_count: number;
  by_association: MonthlyAssociationStat[];
  yearly_months: YearlyMonthStat[]; // Always 12 items (month 1..12)
  excluded_opening_balance_count: number;
  excluded_opening_balance_amount: number;
  undated_payment_count: number;      // Total rows in scope with payment_date IS NULL
  undated_payment_amount: number;
  available_years: number[];          // Distinct years with dated payments (+ current year)
}

// 2) get_monthly_loan_payments
export interface MonthlyPaymentsParams {
  p_year: number;
  p_month: number;
  p_association: string | null;
  p_include_opening_balances: boolean;
  p_limit: number;  // 1..100 (default 50)
  p_offset: number; // >= 0 (default 0)
}

export interface MonthlyPaymentLedgerRow {
  payment_id: string;
  recipient_id: string;
  payment_date: string; // YYYY-MM-DD
  paid_at: string;      // ISO timestamp
  amount: number;
  receipt_path: string | null;
  notes: string | null;
  is_opening_balance: boolean;
  full_name_en: string;
  full_name_zh: string | null;
  association: string;
  total_count: number;  // Total rows matching filter (for pagination)
}

// 3) record_loan_payment / update_loan_payment / delete_loan_payment
export interface PaymentMutationResult {
  payment_id: string;
  recipient_id: string;
  amount: number;
  payment_date: string | null;
  paid_at: string;
  updated_at: string;
  receipt_path: string | null;
  notes: string | null;
  recipient_total_paid: number;
  recipient_status: 'active' | 'completed';
  recipient_updated_at: string;
}
```

### 8.3 Error Codes & Status Mapping

| PostgREST HTTP | Postgres SQLSTATE | Condition | Client Action |
|---|---|---|---|
| `400` | `22023` / `23514` | Invalid amount (`<= 0` or `> 1,000,000`), invalid date (`< 2000-01-01` or future), or invalid year/month | Display inline error / alert; keep dialog open |
| `401` | `PGRST301` | Expired or missing Supabase JWT | Prompt re-sign-in |
| `403` | `42501` | Caller is not `super_admin` | Show permission error banner; fail closed |
| `404` / `400` | `P0002` | Payment or recipient ID not found | Refresh list and inform admin record was removed |
| `500` / network | `53xxx` / `FetchError` | Transient DB/network failure | Show retryable error banner (analytics) or keep mutation dialog open with Retry |

### 8.4 Schema / Client Codegen
`N/A — this repository maintains hand-typed TypeScript interfaces in frontend/src/types/studyLoan.ts and typed RPC wrapper functions in frontend/src/lib/loanPaymentsApi.ts.`

---

## 9. UI/UX Wireframes & Client Architecture

### 9.1 Surface Inventory & Navigation Entry Points
- **Modified Screens:**
  1. [`frontend/src/ui/select.tsx`](../frontend/src/ui/select.tsx): Fix `SelectContent` max-height for Tailwind v3 so all select dropdowns scroll inside the viewport.
  2. [`frontend/src/components/LoanRecipientsStatsPage.tsx`](../frontend/src/components/LoanRecipientsStatsPage.tsx): Add **Overall | Monthly summary** view toggle, scrollable **Filter by association**, Month/Year controls, 12-month yearly strip, per-association monthly breakdown, excluded-row info banner, and paginated itemized payment ledger with jump-to-payments.
  3. [`frontend/src/components/RecordLoanPaymentsPage.tsx`](../frontend/src/components/RecordLoanPaymentsPage.tsx): Wire add/edit/delete to atomic RPCs, add **Edit** button + Edit Payment Dialog, and show undated & opening-balance row badges.
  4. [`frontend/src/components/SuperAdminDashboard.tsx`](../frontend/src/components/SuperAdminDashboard.tsx): Add search bar on **Loan Recipients** tab triggering `RecipientSearchDialog`, pass `onOpenRecipientPayments` into `LoanRecipientsStatsPage`, and track return-to-analytics navigation state so clicking **Back** from `RecordLoanPaymentsPage` returns to where the admin came from (`recipients` or `stats`).
- **New Components / Helpers:**
  1. `frontend/src/components/RecipientSearchDialog.tsx`: Search popup dialog with live filtering, matched-field badges, and one-click **View / Edit** and **Payments** navigation.
  2. `frontend/src/components/LoanMonthlySummarySection.tsx`: Modular Monthly Summary UI section used inside `LoanRecipientsStatsPage.tsx` (keeps `LoanRecipientsStatsPage.tsx` maintainable and clean).
  3. `frontend/src/lib/loanPaymentsApi.ts`: Typed data-access layer wrapping the 5 Supabase RPCs + clean `localStorage` fallback when Supabase is unconfigured.
  4. `frontend/src/lib/searchRecipients.ts`: Pure, unit-testable search & match-reason utility (EN/ZH name, dash-insensitive phone, association, university).
- **Sibling-surface parity:**
  - Shared `SelectContent` fix in `ui/select.tsx` intentionally applies to all dropdowns across the entire app.
  - Search bar intentionally lives **only** on the **Loan Recipients** tab (not `Study Loan Applications` or global header).

### 9.2 UI/UX Wireframes

#### Wireframe 1: `LoanRecipientsStatsPage` — Scrollable Filter + Monthly Summary Mode
```text
+--------------------------------------------------------------------------------+
| <- Back   Loan portfolio analytics                        [ 81 students ]      |
|           Overview, filters, and per-association breakdown                     |
+--------------------------------------------------------------------------------+
|  [ Overall ]   [ * Monthly summary * ]                                         |
+--------------------------------------------------------------------------------+
| Filter by association                                                          |
| +------------------------------------+   Showing 81 students.                  |
| | All associations                v  |                                         |
| +------------------------------------+                                         |
| | All associations                 ✓ |  <- max-h-[min(24rem,70vh)] scrollable  |
| | Batu Gajah Hainan Association...   |     with vertical scrollbar + wheel     |
| | Penang Hainan Association...       |     + keyboard ArrowUp/ArrowDown        |
| | ... (scrollable to bottom) ...     |                                         |
| | Persatuan Hainan Sibu...           |                                         |
| +------------------------------------+                                         |
+--------------------------------------------------------------------------------+
| Monthly period:  [ < ] [ December v ] [ 2026 v ] [ > ]                         |
|                  [ ] Include opening balances                                  |
| (i) 2 opening-balance entries (RM 8,000) & 1 undated payment excluded.         |
+--------------------------------------------------------------------------------+
| +------------------+  +------------------+  +------------------+               |
| | Collected (Dec)  |  | Payments         |  | Students paid    |               |
| | RM 12,400        |  | 34               |  | 31               |               |
| +------------------+  +------------------+  +------------------+               |
+--------------------------------------------------------------------------------+
| 2026 monthly collection overview (click a month to inspect)                    |
|  Jan   Feb   Mar   Apr   May   Jun   Jul   Aug   Sep   Oct   Nov  [Dec]        |
|  [=]   [==]  [=]   [===] [==]  [==]  [===] [==]  [=]   [==]  [==] [====]       |
|  3.2k  5.0k  2.8k  9.1k  6.4k  6.0k  8.5k  5.2k  4.1k  6.8k  7.4k 12.4k        |
+--------------------------------------------------------------------------------+
| Collected by association · December 2026              [ Copy breakdown ]       |
| +----------------------------------------------------------------------------+ |
| | Persatuan Hainan Klang 巴生海南会馆           RM 3,600 (29%)  · 9 payments  | |
| | [========================..................] 8 students                    | |
| | Penang Hainan Association 槟城海南会馆        RM 2,400 (19%)  · 6 payments  | |
| | [================..........................] 6 students                    | |
| +----------------------------------------------------------------------------+ |
+--------------------------------------------------------------------------------+
| Dated payments · December 2026 (34)                     [ Copy payments ]      |
| +------------+--------------------+-------------------+----------+-----------+ |
| | Date       | Student            | Association       | Amount   | Actions   | |
| |------------+--------------------+-------------------+----------+-----------| |
| | 2026-12-15 | Tan Wei Ming 陈伟明 | Klang 巴生海南会馆 | RM 400   | [Rcpt][Pay]| |
| | 2026-12-12 | Lim Mei Ling 林美玲 | Penang 槟城海南... | RM 300   | [Pay]     | |
| +------------+--------------------+-------------------+----------+-----------+ |
|                      Showing 1–34 of 34  [ Load more ]                         |
+--------------------------------------------------------------------------------+
```
*Responsive note:* On mobile (`< 640px`), KPI cards stack 1–3 columns (`grid-cols-1 sm:grid-cols-3`), the 12-month strip scrolls horizontally (`overflow-x-auto`), and the ledger table wraps inside `overflow-x-auto` with a minimum width of `640px`.

#### Wireframe 2: Loan Recipients Tab Search Bar + `RecipientSearchDialog` Popup
```text
Loan Recipients Tab (above recipient cards):
+--------------------------------------------------------------------------------+
| [ Q  Search by name, phone, association, or university...          ] [Search]  |
+--------------------------------------------------------------------------------+

Popup Dialog (opens on click/typing):
+------------------------------------------------------------------------------+
| Search Loan Recipients                                                   [X] |
| Find a student by English/Chinese name, phone, association, or university.   |
+------------------------------------------------------------------------------+
| [ Q  01234567                                                    [Clear] ]   |
| Found 2 matching students (showing 2 of 2)                                   |
+------------------------------------------------------------------------------+
| +--------------------------------------------------------------------------+ |
| | Tan Wei Ming · 陈伟明               [active]      Matched: [Phone]       | |
| | 012-3456789 · Persatuan Hainan Klang · Universiti Malaya                 | |
| | Paid RM 4,000 / RM 12,000  (Left RM 8,000)                               | |
| |                                        [ View / Edit ]   [ $ Payments ]  | |
| +--------------------------------------------------------------------------+ |
| | Lim Wei Jie · 林伟杰                [completed]   Matched: [Phone]       | |
| | 012-3456790 · Penang Hainan Association · USM                            | |
| | Paid RM 12,000 / RM 12,000 (Left RM 0)                                   | |
| |                                        [ View / Edit ]   [ $ Payments ]  | |
| +--------------------------------------------------------------------------+ |
+------------------------------------------------------------------------------+
```
*Interaction note:* Clicking anywhere on a result card opens **View / Edit** (and closes the popup); clicking the **Payments** button calls `e.stopPropagation()`, closes the popup, and opens `RecordLoanPaymentsPage` for that student. Results container is vertically scrollable (`max-h-[60vh] overflow-y-auto`).

#### Wireframe 3: `RecordLoanPaymentsPage` — Payment Row Badges & Edit Payment Dialog
```text
Payment history row:
+------------------------------------------------------------------------------+
| RM 400 · Paid on 2026-12-15              [View receipt] [Edit] [Delete]      |
+------------------------------------------------------------------------------+
| RM 2,000 · Recorded 2025-03-10  [!] No payment date — excluded from monthly  |
|                                                         [Edit] [Delete]      |
+------------------------------------------------------------------------------+

Edit Payment Dialog:
+--------------------------------------------------+
| Edit payment record                          [X] |
| Update the payment date or amount. Existing      |
| receipt attachment is preserved.                 |
+--------------------------------------------------+
| Payment date *                                   |
| [ 2026-12-15                                   ] |
|                                                  |
| Amount (RM) *                                    |
| [ 400                                          ] |
+--------------------------------------------------+
|                    [ Cancel ]  [ Save changes ]  |
+--------------------------------------------------+
```

### 9.3 UI State Matrix

| State | Trigger | Visual / Copy Behavior | User Recovery / Next Action |
|---|---|---|---|
| **Loading** | Fetching monthly summary, monthly ledger, or student payments | Spinner (`Loader2`) + neutral loading label inside section card; submit buttons show `Saving...` and disable to prevent double-submit | Non-blocking; can switch filters or navigate back |
| **Empty (no data)** | 0 recipients in system, or 0 dated payments in entire selected year | Clear headline (*"No dated payments recorded yet"*) + explanation that payments need a payment date under **Record payment / Payments** | Navigate to a student to record or backfill payment dates |
| **Empty (filtered)** | Selected month + association filter returns 0 payments, or search query matches 0 recipients | Monthly: *"No dated payments for [Month Year] in [Association]"* + quick **Show all associations** or click a populated month on the 12-month bar. Search: *"No recipients match '[query]'"* + **Clear search** button | One-click clear filter/search or pick another month |
| **Error (fetch / mutation)** | RPC returns `4xx`/`5xx`/network error | Fetch: red bordered inline banner with error message + **Retry** button. Mutation (add/edit/delete payment): clear error message and **keep modal/form open** with user's entered values preserved | Click **Retry** or fix invalid input |
| **Async / Partial Progress** | Loading next page of monthly ledger (`Load more`) or refreshing summary after filter change | Inline spinner on **Load more** button / subtle updating indicator while keeping previous layout stable (no layout jump) | Wait for completion or change filter |
| **Permission-Gated** | Non-`super_admin` session attempts RPC or accesses dashboard | `App.tsx` never renders `SuperAdminDashboard` for non-`super_admin`; RPC rejects with `42501` and UI shows session/permission error banner | Sign in as `super_admin` |

### 9.4 UX Patterns & Client Guardrails
- **Destructive delete:** Preserves existing typed-`DELETE` confirmation dialog in `RecordLoanPaymentsPage`, now backed by atomic `delete_loan_payment` RPC.
- **Non-destructive commit confirmation:** Both `Add payment` and `Edit payment` warn via confirmation if the new total paid exceeds `loan_amount`; dialogs stay open if the RPC returns an error.
- **React `useEffect` guardrails (`AGENTS.md` §3):**
  - Search filtering & match-field tagging computed cleanly via `useMemo` from `(recipients, query)` — zero `useEffect` state syncing.
  - Edit Payment dialog receives `key={editingPayment.id}` (or initializes form values inside the **Edit** button `onClick` handler) — no prop-mirroring `useEffect`.
  - User filter/month changes trigger RPC fetches directly from typed event handlers (with an in-flight request sequence ref to ignore stale out-of-order responses), avoiding cascading effects.
- **Accessibility:**
  - `aria-label` on search input, month prev/next buttons, and per-row Edit/Payments buttons.
  - Auto-focus search input when `RecipientSearchDialog` opens; `Escape` closes dialog via Radix `DialogPrimitive`.
  - Keyboard-navigable Radix `<Select>` for **Filter by association**.

### 9.5 Component / Module Hierarchy, State & Cache Invalidation
- **Files Modified:**
  - `frontend/src/ui/select.tsx`
  - `frontend/src/types/studyLoan.ts`
  - `frontend/src/components/LoanRecipientsStatsPage.tsx`
  - `frontend/src/components/RecordLoanPaymentsPage.tsx`
  - `frontend/src/components/SuperAdminDashboard.tsx`
- **Files Added:**
  - `database/migrations/20261217100000_loan_analytics_billing_rpcs_and_indexes.sql`
  - `frontend/src/lib/loanPaymentsApi.ts`
  - `frontend/src/lib/searchRecipients.ts`
  - `frontend/src/components/LoanMonthlySummarySection.tsx`
  - `frontend/src/components/RecipientSearchDialog.tsx`
- **State Synchronization & Cache Invalidation:**
  - When a payment is added, edited, or deleted in `RecordLoanPaymentsPage`, the RPC returns `recipient_total_paid`, `recipient_status`, and `recipient_updated_at`. `RecordLoanPaymentsPage` immediately calls `onTotalsUpdated(updatedRecipient)` (updating `SuperAdminDashboard`'s `loanRecipients` array) and refreshes its local `payments` list.
  - When returning via **Back** from `RecordLoanPaymentsPage` to `LoanRecipientsStatsPage`, `LoanMonthlySummarySection` re-fetches fresh monthly summary data (because `LoanRecipientsStatsPage` mounts or receives a `refreshKey` incremented on return) so edited/added payment dates appear immediately in Monthly Summary.
- **Form & Input Validation Alignment:**
  - Client validates `MIN_PAYMENT_DATE = '2000-01-01'`, `<= todayLocalISO()`, `Number.isInteger(amount) && amount >= 1 && amount <= 1_000_000`.
  - Postgres RPCs enforce the exact same bounds (`payment_date >= DATE '2000-01-01' AND payment_date <= CURRENT_DATE + 1`, `amount BETWEEN 1 AND 1000000`).

---

## 10. External Integrations (Optional)

`N/A — no external third-party integrations added. Continues using existing Supabase Postgres and Supabase Storage (study-loan-documents).`

---

## 11. Observability & Operations
- **Structured client error handling:** Surface human-readable Postgres/PostgREST error messages in UI banners/alerts without logging student PII (names, IC, phone) to browser console.
- **Database health checks:** Monitor RPC execution latency and sequential scan counts in Supabase Dashboard → **Reports / Query Performance** for `get_monthly_loan_payment_summary` and `get_monthly_loan_payments`.
- **Consistency audit query:** Admins/engineers can run a one-line reconciliation query in Supabase SQL Editor anytime to confirm zero drift between `study_loan_recipients.total_paid` and `SUM(study_loan_payments.amount)`:
  ```sql
  SELECT r.id, r.full_name_en, r.total_paid, COALESCE(SUM(p.amount), 0) AS payment_sum
  FROM public.study_loan_recipients r
  LEFT JOIN public.study_loan_payments p ON p.recipient_id = r.id
  GROUP BY r.id, r.full_name_en, r.total_paid
  HAVING r.total_paid <> COALESCE(SUM(p.amount), 0);
  ```

---

## 12. Testing Strategy

> Note: This repository currently has no unit/E2E test runner installed (`frontend/package.json` provides `tsc`, `eslint`, and `vite build`). Verification combines static checks, SQL integration verification against Supabase, and structured browser UAT (optionally adding lightweight pure-TS verification scripts if desired).

| Layer | Command / Mechanism | Backing Store | Key Test Cases |
|---|---|---|---|
| **Static & Build** | `npm run typecheck` · `npm run lint` · `npm run build` | None | Zero TypeScript errors, zero ESLint warnings (`--max-warnings 0`), clean production Vite bundle |
| **Database / SQL Integration** | Supabase SQL Editor / `npm run db:push` | Supabase PostgreSQL | 1. Fresh migration runs idempotently (`IF NOT EXISTS`). 2. Non-`super_admin` JWT fails with `42501`. 3. `record_loan_payment` idempotency returns same row on duplicate `idempotency_key`. 4. `update_loan_payment` & `delete_loan_payment` atomically update `total_paid` & `status` (`active` <-> `completed`). 5. `EXPLAIN (ANALYZE, BUFFERS)` confirms index usage. |
| **Logic Verification** | Pure helper verification for `searchRecipients.ts` & localStorage fallback | In-memory | EN name, ZH name, phone with/without dashes (`01234567` vs `012-34567`), association, university, whitespace/case insensitivity, 50-row cap, TSV formula-injection escaping |
| **Browser / Visual UAT** | `npm run dev` on Desktop (`1280×720`) & Mobile (`375×812`) | Live Supabase + localStorage fallback | 1. Scroll **Filter by association** top-to-bottom. 2. Switch Overall <-> Monthly summary, change month/year, toggle opening balances, click 12-month bar, copy TSV, jump to Payments & Back. 3. Edit a payment's date & amount, verify receipt preserved and monthly total updates immediately. 4. Search popup on Loan Recipients tab -> navigate to View/Edit and Payments. |

---

## 13. Deployment, Configuration & Runbook

### 13.1 Configuration & Environment Variables

| Variable / Setting | Service | Required | Example / Format | Notes |
|---|---|:---:|---|---|
| `VITE_SUPABASE_URL` | Frontend (Vite / Netlify) | Yes (prod) | `https://<ref>.supabase.co` | Existing; falls back to localStorage if unset |
| `VITE_SUPABASE_ANON_KEY` | Frontend (Vite / Netlify) | Yes (prod) | `eyJhbGci...` | Existing; RPCs authenticate via user's Supabase Auth JWT |

No new environment variables or secrets are required.

### 13.2 Provisioning & Migration Order
1. Apply `database/migrations/20261217100000_loan_analytics_billing_rpcs_and_indexes.sql` via `npm run db:push` (or Supabase SQL Editor).
2. Verify the 5 RPC functions exist and run the `EXPLAIN (ANALYZE, BUFFERS)` check in §5.3.
3. Run `npm run typecheck && npm run lint && npm run build`.
4. Deploy frontend to Netlify (`studyloan-hainan.netlify.app`).
5. Update [`docs/SUPABASE_SETUP.md`](./SUPABASE_SETUP.md) §3c to note the new payment RPCs and `payment_date` / `idempotency_key` / `updated_at` columns.

### 13.3 Operational Runbook
- **Symptom 1: Monthly Summary shows `403 / super_admin role required` for a legitimate admin.**
  - *Diagnosis:* Check `SELECT id, email, role FROM public.profiles WHERE email = '<admin-email>';`.
  - *Remediation:* Ensure the user's `profiles.role = 'super_admin'` and have them sign out & sign back in to refresh their session.
- **Symptom 2: Monthly total looks lower than expected.**
  - *Diagnosis:* Check the excluded-rows banner in Monthly Summary (undated rows where `payment_date IS NULL` or opening-balance rows).
  - *Remediation:* Toggle **Include opening balances** to confirm, or open the student's **Payments** page and use **Edit** to backfill missing `payment_date` values.
- **Symptom 3: Historical drift between `study_loan_recipients.total_paid` and `study_loan_payments`.**
  - *Diagnosis:* Run the consistency audit query in §11.
  - *Remediation:* Editing or saving any payment via the new RPCs auto-reconciles that student, or run a targeted one-time SQL reconciliation `UPDATE` inside a transaction.
- **Rollback steps:** Roll back the Netlify deploy to the previous build. The additive DB migration requires no destructive rollback.
