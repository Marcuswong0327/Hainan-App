# PRD: Loan Analytics Monthly Summary, Date-Tracked Billing & Recipient Search

---

## 1. Document Control

| Field | Value |
|---|---|
| **Feature Name** | Loan Analytics Monthly Summary, Date-Tracked Billing & Recipient Search |
| **Document Status** | `Draft` |
| **Product Owner** | Marcus Wong (`super_admin`, Federation / 总会管理中心) |
| **Engineering Lead** | Antigravity / Engineering Team |
| **Design / UX Owner** | Product & Frontend Engineering |
| **Target Release** | Q4 2026 (Next Super Admin Release) |
| **Related TRD** | [`docs/trd-loan-analytics-billing-search.md`](./trd-loan-analytics-billing-search.md) |
| **Related Docs / Links** | [`AGENTS.md`](../AGENTS.md), [`docs/SUPABASE_SETUP.md`](./SUPABASE_SETUP.md), [`database/sql/study_loan_recipients_complete_setup.sql`](../database/sql/study_loan_recipients_complete_setup.sql) |
| **Last Updated** | 2026-12-17 |

---

## 2. Executive Summary & Problem Statement

### 2.1 Background & Context
The Malaysia Hainan Federation (总会管理中心) uses the **Super Admin Dashboard** (`SuperAdminDashboard`) to manage study loan recipients across dozens of affiliate associations (such as Batu Gajah, Penang, Perak, Klang, Kuantan, Sibu, etc.), record student repayments (`RecordLoanPaymentsPage`), and review portfolio analytics (`LoanRecipientsStatsPage`). As the recipient roster has grown to 80+ students across 15+ associations, three operational bottlenecks have emerged in day-to-day treasury tracking and recipient lookup.

### 2.2 Problem Statement
- **Who is affected:** Super Admins (`super_admin`) managing study loan collections, monthly treasury reconciliations, and branch association reporting.
- **Current workaround:**
  1. **Unscrollable association dropdown:** In **Loan portfolio analytics** → **Filter by association**, the dropdown extends past the bottom of laptop screens with no scroll cap, making associations near the bottom (e.g., Sibu and alphabetically later branches) unreachable without zooming out the browser.
  2. **No monthly collection reporting:** **Loan portfolio analytics** only aggregates cumulative lifetime `loan_amount` and `total_paid` from `study_loan_recipients`. Admins cannot see how much money was collected in a specific month (e.g., November 2026) broken down by association, nor review the dated payments that make up that monthly total.
  3. **No edit/backfill for payment dates:** Under a student's **Loan repayments** (`RecordLoanPaymentsPage`), existing payment rows can only be added or deleted—not edited. If a payment has a wrong date or missing `payment_date`, admins must delete the row and re-upload the receipt just to fix the date.
  4. **No quick recipient search:** On the **Loan Recipients** tab, admins must manually scroll through all 80+ student cards to locate a student by name, phone number, association, or university.
- **Business impact:** Slow monthly financial reconciliation with affiliate associations, risk of inaccurate monthly collection figures (especially when historical opening balances are mixed with current repayments), accidental data/receipt loss when fixing payment dates, and wasted admin time locating student profiles.

### 2.3 Proposed Solution (High-Level)
Deliver four tightly integrated improvements across the Super Admin study-loan workflow:
1. **Scrollable Association Filter Dropdown:** Fix the dropdown viewport height cap so **Filter by association** (and all shared `SelectContent` dropdowns) scrolls smoothly within the viewport on desktop and mobile screens.
2. **Monthly Summary Mode in Loan Portfolio Analytics:** Add an **Overall** / **Monthly summary** mode switcher inside **Loan portfolio analytics** (`LoanRecipientsStatsPage`). Monthly summary tracks collections from `study_loan_payments` rows that have a recorded `payment_date`, excludes auto-generated opening-balance entries by default (with an explicit opt-in toggle), respects the scrollable association filter, and provides:
   - Month & Year selector
   - KPI summary cards (Total Collected, Payment Count, Unique Students Paid)
   - 12-month yearly collection overview bar for the selected year
   - Per-association monthly collection breakdown
   - Expandable/itemized dated payment ledger with TSV copy/export and one-click jump to each student's **Loan repayments** page
3. **Edit / Backfill Payment Date & Amount under Billing (`RecordLoanPaymentsPage`):** Add an **Edit** action on each payment history row so admins can correct or backfill `payment_date` and `amount` without deleting the row or losing the attached receipt, plus an explicit visual badge on any legacy row missing a `payment_date`.
4. **Generic Loan Recipient Search Bar + Popup Navigation:** Add a search bar on the **Loan Recipients** tab that opens a popup dialog showing live-filtered matching recipients across **English name, Chinese name, phone number (dash-insensitive), association name, and university name**, with one-click **View / Edit** and **Payments** navigation from every result row.

---

## 3. Goals, Non-Goals & Success Metrics

### 3.1 Goals
1. Make 100% of associations in **Filter by association** reachable via smooth mouse-wheel, scrollbar, touch, and keyboard scrolling on standard laptop viewports (e.g., 1280×720 / 1366×768) and mobile screens.
2. Enable Super Admins to reconcile monthly study-loan collections per association in under 30 seconds using verified `payment_date` records, without contamination from historical opening balances or undated records.
3. Eliminate destructive delete-and-reupload workarounds when correcting or backfilling a payment's date or amount.
4. Enable Super Admins to locate any Loan Recipient by name (EN/ZH), phone number, association, or university and navigate to their details or payment ledger in under 5 seconds.

### 3.2 Non-Goals (Explicitly Out of Scope)
- **Searching `study_loan_applications` (online/paper applicants) in the generic search bar:** Explicitly excluded per product alignment; search lives on the **Loan Recipients** tab and searches `study_loan_recipients` only.
- **Global header search across unrelated modules (Events, Welfare, Associations):** Deferred; only Study Loan tabs are active in `SuperAdminDashboard`.
- **Sub-Admin / Sub-Editor / Public access to analytics or search:** `SubAdminDashboard` and `SubEditorDashboard` are currently commented out in `App.tsx`; only `super_admin` has access to `SuperAdminDashboard`, `LoanRecipientsStatsPage`, and `RecordLoanPaymentsPage`.
- **PDF/Excel binary invoice generation or automated bank statement reconciliation:** Out of scope for this release; tab-separated (TSV) clipboard copy (matching existing "Copy list" convention) is provided for Excel/email pasting.
- **Replacing receipt files during payment edit:** Payment edit focuses on `payment_date` and `amount` (preserving the existing receipt). Replacing a receipt remains out of scope for this release (admins can delete & re-add if a receipt image itself was wrong).
- **Bulk CSV import of payments:** Out of scope.

### 3.3 Success Metrics (KPIs)

| Metric | Baseline | Target | Measurement Method | Timeframe |
|---|---|---|---|---|
| Association filter reachability on 768px-height screens | Bottom ~30% clipped off-screen | 100% of associations reachable via scroll | Manual UAT on 1280×720, 1366×768, and 375×812 viewports | At launch |
| Time to verify a month's collection total per association | Manual Excel calculation (~10–15 min) | < 30 seconds in Monthly Summary | Admin UAT timed walkthrough | 30 days post-launch |
| Accounting accuracy of monthly totals vs. dated receipts | N/A (no monthly report) | 100% match with `SUM(amount)` of non-opening-balance dated `study_loan_payments` | Automated SQL verification & UAT spot-check | Ongoing |
| Time to locate a student & open Details or Payments | 20–60 sec manual scrolling | < 5 seconds via Search Popup | Admin UAT timed walkthrough | 30 days post-launch |
| Payment date correction without receipt loss | 0% (must delete & re-upload) | 100% editable in-place with atomic balance recalculation | Integration test + UAT | Ongoing |

---

## 4. Personas, Roles & Access Matrix

### 4.1 Target Personas
- **Federation Super Admin (`super_admin`):** Treasury/secretariat officer at Malaysia Hainan Federation (总会管理中心) who records incoming student repayments, reconciles monthly collections by affiliate association, edits student records, and answers branch inquiries by phone/name/university. Uses desktop/laptop Chrome and occasionally mobile.
- **Branch Sub-Admin / Sub-Editor (`sub_admin`, `sub_editor`):** Future branch-level officer roles defined in `profiles` (`AuthContext.tsx`) but currently inactive/commented out in `App.tsx`. Must remain denied from Super Admin analytics, billing mutations, and recipient search.
- **Public Member / Student (`public`):** Student or association member viewing their own study loan application/status via `PublicHomePage` / `StudyLoanStatusPage`. Must have zero access to other students' records, portfolio analytics, or admin payment mutations.

### 4.2 Access & Data Scoping Matrix

> Roles match `UserRole` in [`frontend/src/AuthContext.tsx`](../frontend/src/AuthContext.tsx) and `profiles.role` in [`docs/SUPABASE_SETUP.md`](./SUPABASE_SETUP.md).

| Capability | `super_admin` | `sub_admin` | `sub_editor` | `public` | Data Scope Applied? |
|---|:---:|:---:|:---:|:---:|:---:|
| Filter Loan Portfolio Analytics by association (scrollable) | Yes | No | No | No | Federation-wide (`super_admin` only; fail-closed for non-`super_admin`) |
| View Monthly Summary stats & per-association breakdown | Yes | No | No | No | Federation-wide (`super_admin` only; optional association filter) |
| View itemized monthly payment ledger & copy TSV | Yes | No | No | No | Federation-wide (`super_admin` only) |
| Record / Edit / Delete student payments & dates | Yes | No | No | No | Federation-wide (`super_admin` only; enforced in DB RPC) |
| Use Loan Recipients Search Bar & Popup navigation | Yes | No | No | No | Federation-wide `study_loan_recipients` (`super_admin` only) |

---

## 5. User Stories & End-to-End Flows

### 5.1 Core User Stories
- **US-01 (Scrollable Filter):** As a Super Admin viewing **Loan portfolio analytics**, I want the **Filter by association** dropdown to be scrollable within the viewport, so that I can select any affiliate association regardless of how many associations exist.
- **US-02 (Monthly Collection Summary):** As a Super Admin, I want to switch **Loan portfolio analytics** to **Monthly summary** and select a month and year, so that I can see total money collected in that month broken down by each association and compare months across the year.
- **US-03 (Clean Date-Based Accounting):** As a Super Admin, I want monthly collections to count only payments that have a recorded `payment_date` and exclude historical "Opening balance" rows by default (with an option to include them), so that my monthly report reflects real cash collected that month.
- **US-04 (Payment Ledger Drill-Down & Billing Date Fix):** As a Super Admin, I want to inspect individual dated payments for a month (and jump to a student's **Loan repayments** page to edit or backfill a payment's date/amount without losing the receipt), so that billing records stay accurate and auditable.
- **US-05 (Generic Recipient Search Popup):** As a Super Admin on the **Loan Recipients** tab, I want to type a student's English/Chinese name, phone number, association name, or university name into a search bar and see matching students in a popup dialog, so that I can jump directly to **View / Edit** or **Payments** in one click.

### 5.2 Happy-Path Flows

#### Flow A: Monthly Summary & Per-Association Breakdown
1. **Entry point:** Super Admin opens **Loan Recipients** tab → clicks **Overall stats** (labeled **Portfolio analytics** or **Overall stats**) to open **Loan portfolio analytics** (`LoanRecipientsStatsPage`).
2. **Configuration / input:** Admin switches the top view toggle from **Overall** to **Monthly summary**. The page defaults to the current year and month (or latest month with dated payments if current month has none, clearly indicated—defaulting to current calendar year/month with quick year/month navigation), keeping the scrollable **Filter by association** active.
3. **Inspection:** Admin views:
   - Monthly KPI cards (Collected this month, Payments count, Students paid)
   - A 12-month yearly bar/summary strip for the selected year (clicking any month switches directly to that month)
   - Per-association monthly breakdown cards/rows (association name, amount collected, payment count, share of monthly total)
   - An expandable or filterable itemized payment ledger showing Date, Student (EN/ZH), Association, Amount, Receipt link (if attached), and a **Payments** jump action.
4. **Export / Drill-down:** Admin clicks **Copy monthly summary** (or **Copy payment list**) to copy TSV for Excel/email, or clicks a student row's **Payments** button to open `RecordLoanPaymentsPage` for that student (returning back to Analytics when clicking **Back**).

#### Flow B: Editing / Backfilling a Payment Date under Billing (`RecordLoanPaymentsPage`)
1. **Entry point:** Admin opens a student's **Record payment / Payments** page (from **Loan Recipients**, from the Search Popup, or from the Monthly Summary ledger).
2. **Inspection:** Payment history lists each payment with its `payment_date` (or an amber **"No date — excluded from monthly stats"** badge if `payment_date` is null) and an **"Opening balance"** tag if applicable.
3. **Edit & Commit:** Admin clicks **Edit** on a payment row → a dialog opens pre-filled with `payment_date` and `amount` → admin updates the date (and/or amount) and clicks **Save changes** (if new total exceeds loan amount, a confirmation prompt warns before committing).
4. **Execution & feedback:** A single atomic database transaction updates the payment row and recalculates the student's `total_paid` and `status` (`active` / `completed`). The UI updates immediately and preserves the existing receipt attachment.

#### Flow C: Generic Search Bar + Popup Navigation
1. **Entry point:** On the **Loan Recipients** tab in `SuperAdminDashboard`, Admin clicks or types into the **Search recipients** bar (placeholder: *"Search by name, phone, association, or university…"*).
2. **Live Popup:** A popup dialog opens focused on the search input. As the admin types, matching `LoanRecipient` records appear live with matched-field badges (e.g., `Name`, `Phone`, `Association`, `University`), displaying English name, Chinese name, phone, association, university, status badge, and Paid / Remaining amounts.
3. **Navigation:**
   - Clicking the result row (or its **View / Edit** button) closes the popup and opens the existing **View / Edit** recipient dialog for that student.
   - Clicking the **Payments** button on a result row closes the popup and navigates straight to `RecordLoanPaymentsPage` for that student.

---

## 6. Functional Requirements

Prioritization legend: **P0** = Must-have for launch · **P1** = Strongly desired for launch · **P2** = Nice-to-have / fast follow.

| ID | Priority | Requirement | Acceptance Criteria (Testable) |
|---|:---:|---|---|
| **FR-01** | P0 | Scrollable association filter dropdown | Given 15+ associations exist in `LoanRecipientsStatsPage`, when the user opens **Filter by association** on a 1280×720 or 375×812 viewport, then the dropdown list is capped within the visible viewport height (`<= min(24rem, available viewport height)`) and smoothly scrolls to expose the first through last association without clipping past the screen edge. |
| **FR-02** | P0 | Shared `SelectContent` Tailwind v3 height fix | Given any Radix `<SelectContent>` in the app uses the shared `frontend/src/ui/select.tsx`, when rendered with more items than fit on screen, then the dropdown enforces a valid Tailwind v3 max-height (`max-h-[min(24rem,var(--radix-select-content-available-height))]`) and vertical scroll (`overflow-y-auto`). |
| **FR-03** | P0 | Overall vs. Monthly summary mode switcher | Given a Super Admin is on `LoanRecipientsStatsPage`, when they toggle between **Overall** and **Monthly summary**, then the view switches between cumulative lifetime metrics and monthly dated-collection metrics while preserving the selected **Filter by association**. |
| **FR-04** | P0 | Monthly collection stats & per-association breakdown | Given dated rows exist in `study_loan_payments` for selected month `YYYY-MM`, when the user views **Monthly summary**, then the page displays (a) KPI totals for collected amount (RM), payment count, and unique students paid, and (b) a per-association breakdown sorted by collected amount descending showing association name, collected RM, payment count, unique students, and % share of that month's total. |
| **FR-05** | P0 | Date-tracked billing rule & opening-balance exclusion | Given `study_loan_payments` contains rows with `payment_date IS NULL` and/or opening-balance rows (`notes ILIKE 'Opening balance%'`), when **Monthly summary** loads with default settings, then rows with `payment_date IS NULL` are never included in monthly totals, opening-balance rows are excluded by default, a toggle **"Include opening balances"** allows opting them in, and an informational banner displays the count/amount of excluded undated or opening-balance rows when > 0. |
| **FR-06** | P0 | 12-month yearly overview strip | Given a year is selected in **Monthly summary**, when the view renders, then all 12 months (`Jan`–`Dec`) of that year are shown with their collected RM amounts (respecting the active association filter and opening-balance toggle), and clicking any month immediately selects that month for the breakdown and itemized ledger. |
| **FR-07** | P0 | Itemized monthly payment ledger & navigation | Given a month is selected in **Monthly summary**, when payments exist in that month (and association filter), then an itemized table/list displays payment date, student name (EN/ZH), association, amount (RM), receipt view button (if present), and a **Payments** button that navigates directly to that student's `RecordLoanPaymentsPage` (with **Back** returning to Analytics). |
| **FR-08** | P1 | Copy monthly report & payment ledger as TSV | Given the user is viewing **Monthly summary** with ≥ 1 payment, when they click **Copy breakdown** or **Copy payments**, then a tab-separated (TSV) summary/ledger is copied to the clipboard suitable for pasting into Excel or email, with user confirmation feedback. |
| **FR-09** | P0 | Edit / backfill payment date & amount in `RecordLoanPaymentsPage` | Given a Super Admin opens `RecordLoanPaymentsPage` for a student, when they click **Edit** on an existing payment row, change `payment_date` (within `2000-01-01`..today) and/or `amount` (positive integer `<= 1,000,000`), and click **Save changes**, then the database atomically updates `study_loan_payments` and recalculates `study_loan_recipients.total_paid` and `status`, preserving `receipt_path`. |
| **FR-10** | P0 | Undated payment visual indicator under billing | Given a payment row in `RecordLoanPaymentsPage` has `payment_date === null`, when payment history renders, then that row displays an explicit warning badge (`No payment date — excluded from monthly stats`) and its **Edit** button allows setting a `payment_date`. |
| **FR-11** | P0 | Generic Loan Recipients search bar & popup | Given a Super Admin is on the **Loan Recipients** tab, when they click or type into the search bar, then a popup dialog opens and filters `loanRecipients` live across `full_name_en`, `full_name_zh`, `phone_number` (matching with or without hyphens/spaces), `association`, and `university`, displaying up to 50 results (with total match count) and showing which field(s) matched. |
| **FR-12** | P0 | Search popup one-click navigation | Given matching recipients are displayed in the search popup, when the user clicks a result row or its **View / Edit** button, then the popup closes and opens the recipient's **View / Edit** details modal; when the user clicks a result row's **Payments** button, then the popup closes and navigates directly to `RecordLoanPaymentsPage` for that recipient. |

### 6.1 Affected Surfaces & UX Guidelines
- **Entry points & navigation:**
  - **Loan Recipients tab** (`SuperAdminDashboard.tsx`): New search bar above the recipient list (next to/below the revision notice) opening `RecipientSearchDialog`. Existing **Overall stats** button (may retain label or read **Loan stats**) opens `LoanRecipientsStatsPage`.
  - **Loan portfolio analytics** (`LoanRecipientsStatsPage.tsx`): Scrollable **Filter by association**, new **Overall | Monthly summary** segmented toggle, Month/Year picker, 12-month strip, per-association monthly breakdown, and itemized dated payment ledger with direct jump to `RecordLoanPaymentsPage`.
  - **Loan repayments** (`RecordLoanPaymentsPage.tsx`): New **Edit** button per payment row + Edit Payment modal dialog + undated/opening-balance row badges.
- **Sibling-surface parity:**
  - Fixing `max-h` in `frontend/src/ui/select.tsx` intentionally benefits **all** `<SelectContent>` dropdowns across the app (including `LoanRecipientsStatsPage`, `AddStudyLoanApplicationPage`, `AddLoanRecipientPage`, `LoansPage`) with consistent viewport-aware scrolling.
  - The generic search bar is intentionally scoped **only** to the **Loan Recipients** tab (not `Study Loan Applications` and not the global dashboard header), per product alignment.
- **Confirmation & recovery patterns:**
  - **Payment delete:** Keeps existing typed `DELETE` confirmation dialog in `RecordLoanPaymentsPage` (now backed by an atomic RPC).
  - **Payment edit (overpayment warning):** If an edited payment amount pushes `total_paid > loan_amount`, display a pre-commit confirmation prompt before saving. On mutation error, keep the Edit Payment dialog open so admin edits are not lost.
- **Repo UX / interface conventions:**
  - Use existing Radix UI / shadcn-style primitives in `frontend/src/ui/` (`Select`, `Dialog`, `Card`, `Button`, `Badge`, `Input`, `Switch`/`Checkbox`) and Lucide icons.
  - Maintain clear high-contrast dialog styling (`bg-white text-slate-900` / `text-black` per existing `SuperAdminDashboard` and `RecordLoanPaymentsPage` modals) and mobile-first responsive tables (`overflow-x-auto`).
  - Currency formatted as whole Ringgit `RM X,XXX` with `tabular-nums`.
- **Empty states, copy & wireframes:** Detailed ASCII wireframes and the 6-state UI matrix live in [`docs/trd-loan-analytics-billing-search.md`](./trd-loan-analytics-billing-search.md) §9.

---

## 7. Non-Functional Requirements

| Category | Requirement |
|---|---|
| **Performance** | Monthly summary RPC returns aggregated monthly + yearly stats in `< 300ms` p95 for up to 50,000 payment rows. Search popup filtering responds in `< 50ms` client-side (for current roster <= 500 students) or `< 250ms` via indexed query if scaled later. |
| **Limits & Quotas** | Monthly itemized payment ledger paginated/bounded at max `100` rows per page (`p_limit <= 100`). Search popup caps rendered result rows at `50` with a total match count badge. Payment amount capped at `1..1,000,000` RM; `payment_date` bounded to `2000-01-01`..current local date. |
| **Reliability & Async SLA** | All payment create/update/delete operations commit payment mutation + recipient `total_paid`/`status` recalculation atomically inside a single Postgres transaction (zero partial writes). New payment creation supports an `idempotency_key` to prevent duplicates on network retries. Zero external I/O (Storage uploads/deletes) inside DB transactions. |
| **Security & Privacy** | Only authenticated `super_admin` users may invoke payment-mutation and monthly-analytics RPCs (server-side check against `public.profiles.role = 'super_admin'`). Parameterized SQL only; no raw SQL string interpolation. No student PII logged to browser console or server error strings. |
| **Auditability** | Every `study_loan_payments` row tracks `paid_at` (creation timestamp), `payment_date` (actual payment date), and `updated_at` (last edited timestamp) so date/amount corrections remain traceable. |
| **Accessibility & Compatibility** | Full keyboard navigation in the scrollable association `<Select>` (Arrow Up/Down, Enter, Escape), keyboard accessibility in the Search Popup (auto-focused input, Escape to close, Tab/Enter on actions), and responsive layouts down to `375px` mobile width across Chrome, Safari, and Edge. |

---

## 8. Edge Cases, Limits & Failure States

| Scenario | Expected System Behavior | Expected User-Facing Experience / Message |
|---|---|---|
| **Auth session expired or non-`super_admin` caller** | Database RPC fails closed with `403`/`insufficient_privilege`; no data returned or mutated. | Inline error banner prompting re-sign-in; mutation dialogs remain open so input isn't lost. |
| **Selected month has 0 dated payments** | RPC returns empty per-association array and `0` KPI totals; 12-month strip still shows all 12 months for the year so admin can click a month that has payments. | Friendly empty state: *"No dated payments recorded for [Month Year]"* + hint to pick another month from the yearly bar (or clear association filter). |
| **Payments exist with `payment_date IS NULL` or `Opening balance`** | Undated rows excluded from monthly totals; opening-balance rows excluded unless toggle is enabled. Counts/totals of excluded rows are returned as metadata. | Informational banner: *"X undated payment(s) are excluded from monthly totals"* and/or *"X opening-balance entry(ies) excluded — toggle 'Include opening balances' to view."* |
| **User clicks "Save payment" twice on slow connection** | Client generates a per-submission `idempotency_key`; Postgres `UNIQUE` constraint prevents duplicate insert and returns existing result safely. | Button disabled while saving (`Saving...`); no duplicate payment rows created. |
| **Payment edit fails (network error / validation / DB constraint)** | Postgres rolls back the entire transaction; `study_loan_recipients.total_paid` stays consistent. | Alert/inline error message inside the Edit Payment dialog; dialog stays open with user's edited values intact for retry. |
| **Search query uses non-formatted phone (`0123456789` vs `012-3456789`) or mixed case / whitespace** | Search normalizes whitespace, compares case-insensitively, and compares digits-only for phone matching. | Matching students appear immediately regardless of hyphen/space formatting. |
| **Search query matches > 50 recipients** | Render top 50 sorted by relevance/name and display total match count. | Header displays *"Showing 50 of N matches — type more to narrow results."* |
| **Offline / localStorage fallback mode (Supabase unconfigured)** | Monthly summary, payment edit, and search fall back cleanly to `localStorage` (`myHainanLoanRecipients` / `myHainanLoanPayments`) using the same date and opening-balance rules. | Feature remains functional in local demo mode without crashes. |

---

## 9. Compliance, Privacy & Legal Considerations

- **Data retention & PII:** Student names (EN/ZH), phone numbers, emails, university, and repayment records are personal data under Malaysia's **Personal Data Protection Act (PDPA 2010)**. All data stays inside the organization's Supabase project; no new third-party analytics or external APIs receive PII.
- **Consent & opt-out:** N/A — internal administrative reporting and lookup tool used exclusively by authorized `super_admin` treasury staff for existing loan agreements.
- **Third-party subprocessors:** Supabase (existing database & private Storage bucket `study-loan-documents` with short-lived 1-hour signed URLs for receipts). No new subprocessors added.

---

## 10. Rollout Plan & Dependencies

### 10.1 Dependencies & Prerequisites
- Additive Supabase SQL migration deployed (`database/migrations/20261217100000_loan_analytics_billing_rpcs_and_indexes.sql`) creating:
  - `study_loan_payments.idempotency_key` (`TEXT`, nullable) and `updated_at` (`TIMESTAMPTZ`)
  - Partial/composite indexes on `study_loan_payments`
  - Atomic RPC functions: `record_loan_payment`, `update_loan_payment`, `delete_loan_payment`, `get_monthly_loan_payment_summary`, `get_monthly_loan_payments`
- Frontend build passes `npm run typecheck`, `npm run lint`, and `npm run build` before deploying to Netlify (`studyloan-hainan.netlify.app`).

### 10.2 Phased Rollout
1. **Database Migration First (Backward Compatible):** Apply additive SQL migration in Supabase. Existing frontend continues working seamlessly while new RPCs and indexes become live.
2. **Staging / Local Verification:** Run `EXPLAIN (ANALYZE, BUFFERS)` on the new indexes, verify RPC permission checks, and complete manual UAT across desktop (1280×720) and mobile (375×812).
3. **Production Deployment (Netlify):** Deploy frontend bundle to production; spot-check Monthly Summary totals against raw SQL `SUM(amount)` for the current month.

### 10.3 Rollback / Kill-Switch Strategy
- **Frontend rollback:** Instant one-click rollback to the previous Netlify deploy.
- **Database safety:** Migration is strictly additive (nullable columns, new indexes, new RPC functions); rolling back the frontend requires zero destructive DB rollback.

---

## 11. Open Questions & Decisions Log

| # | Question | Owner | Status | Resolution |
|---|---|---|---|---|
| 1 | Where should Monthly Summary live and how does it connect to billing payments? | Marcus Wong | `Resolved` | Inside `LoanRecipientsStatsPage` via an **Overall** / **Monthly summary** switcher, sourced from `study_loan_payments` rows that have a `payment_date` (2026-12-17). |
| 2 | How should "Opening balance" rows and undated (`payment_date IS NULL`) rows be handled? | Marcus Wong | `Resolved` | Only include payments with a recorded `payment_date`; exclude "Opening balance" rows by default with an opt-in toggle and an informational note when rows are excluded (2026-12-17). |
| 3 | What level of detail should Monthly Summary show? | Marcus Wong | `Resolved` | Month & Year picker, KPI cards, 12-month yearly overview bar, per-association breakdown, expandable/itemized dated payment ledger with TSV copy and jump to student's Payments page (2026-12-17). |
| 4 | Where should the generic search bar live and which entities should it search? | Marcus Wong | `Resolved` | On the **Loan Recipients** tab only, searching `Loan Recipients` (`study_loan_recipients`) across EN/ZH name, phone (dash-insensitive), association, and university (2026-12-17). |
| 5 | How should clicking a matched person in the search popup navigate? | Marcus Wong | `Resolved` | Popup dialog shows live results with one-click **View / Edit** and **Payments** actions; clicking the row opens **View / Edit** (2026-12-17). |
| 6 | Should admins be able to edit/backfill payment dates on existing rows in `RecordLoanPaymentsPage`? | Marcus Wong | `Resolved` | Yes — add in-place **Edit** (date & amount) on existing payment rows and a warning badge on undated rows so dates can be fixed without deleting & re-uploading receipts (2026-12-17). |

---

## 12. Sign-Off

| Role | Name | Date | Status |
|---|---|---|---|
| Product | Marcus Wong | 2026-12-17 | Pending |
| Engineering | Antigravity | 2026-12-17 | Pending |
| Security / Ops | Marcus Wong | 2026-12-17 | Pending |
