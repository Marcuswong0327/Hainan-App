# Project Rules

These rules apply across this repository. Follow each section whenever working on files matching its listed scope.

---

## 1. Production ACID & Concurrency Rules (Supabase + Postgres + TypeScript)

**Applies to:** `frontend/src/**/*.{ts,tsx}`, `backend/functions/**/*.ts`, `database/migrations/**/*.sql`, `database/sql/**/*.sql`

Whenever writing, modifying, or reviewing database operations, enforce strict ACID compliance and Postgres concurrency best practices. Never write naive "happy-path" CRUD code that risks race conditions or partial writes.

In this repo, database access happens via `@supabase/supabase-js` (`frontend/src/lib/supabase.ts` and `backend/functions/**`) and SQL migrations/functions (`database/migrations/**`, `database/sql/**`). Because each Supabase PostgREST call (`supabase.from(...)`) runs in its own isolated HTTP request and database transaction, multi-step operations must be moved into Postgres functions (`supabase.rpc(...)`).

### 1.1 Atomicity: Database Transactions via Postgres RPC Functions

- **Multi-Step Writes:** Any operation performing two or more writes (across the same or different tables) MUST be executed inside a single Postgres transaction via a PL/pgSQL function (`CREATE OR REPLACE FUNCTION ...`) called with `supabase.rpc(...)` (or an explicit `BEGIN ... COMMIT` block in SQL scripts). Never chain sequential `supabase.from(...).insert()` / `.update()` / `.delete()` calls for an atomic workflow—if a later step fails, earlier writes remain committed.
- **Single Transaction Scope:** Keep all dependent reads and writes inside the same RPC function so Postgres automatically rolls back every change if any statement fails.
- **No Loops with Standalone Writes:** Never run `supabase.from(...).insert()`, `.update()`, or `.delete()` inside a `for` or `Promise.all` loop for related writes. Batch single-table writes in one array payload (`insert(rows)` / `upsert(rows)`), or pass the batch as `jsonb` into a single Postgres RPC function.

### 1.2 Consistency & Isolation: Prevent Race Conditions

- **Atomic Operators First:** Never use read-modify-write patterns in TypeScript (e.g., fetching `balance`, computing `balance - amount`, and calling `.update({ balance })`). Perform atomic SQL updates inside a Postgres RPC function with `WHERE` guards (e.g., `UPDATE accounts SET balance = balance - p_amount WHERE id = p_id AND balance >= p_amount RETURNING *`).
- **Pessimistic Locking for High Contention:** For financial transfers, loan disbursements/repayments, quota allocations, or status transitions where complex checks are needed before writing, lock the target row inside the RPC transaction using `FOR UPDATE`:
  ```sql
  SELECT * INTO v_record
  FROM public.table_name
  WHERE id = p_id
  FOR UPDATE;
  ```
- **Optimistic Concurrency Control (OCC):** When tables include a `version` integer column, enforce version checking on updates (`WHERE id = p_id AND version = p_current_version`, setting `version = version + 1` in SQL/RPC, or `.eq('id', id).eq('version', currentVersion)` for single-row updates) and throw a conflict error if zero rows are affected.
- **Serializable Isolation for Critical Paths:** For operations vulnerable to write skew (e.g., enforcing global limits or complex multi-row invariants), run the transaction at `SERIALIZABLE` isolation (`BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE; ... COMMIT;`) when using a direct Postgres client/procedure, or combine strict unique/exclusion constraints and `FOR UPDATE` locks on a parent/coordination row inside RPC functions, retrying cleanly on SQLSTATE `40001` (serialization failure).

### 1.3 Durability, Supabase Pool & Edge Function Constraints

- **Keep Transactions Short (No External I/O):** Supabase routes traffic through Supavisor connection pooling and enforces Postgres statement/connection limits. NEVER perform external network calls (Firebase/FCM push notifications, Gemini API, webhooks, Storage uploads, third-party HTTP calls) inside a database transaction—holding open transactions ties up Postgres connections and row locks. Perform external calls before or after the transaction commits, or persist a durable outbox/queue row (such as `scheduled_notifications`) inside the transaction and process it asynchronously in an Edge Function (`backend/functions/**`).
- **Idempotency on Mutations:** For critical state-changing mutations (payments, loan disbursements, notification dispatches, webhooks), require and enforce an `idempotency_key` (`UNIQUE` constraint) checked inside the transaction (`INSERT ... ON CONFLICT (idempotency_key) DO NOTHING`) to prevent duplicate processing on network retries.
- **Explicit Error Handling:**
  - In PL/pgSQL, do not swallow errors inside a `BEGIN ... EXCEPTION` block unless explicitly handling a known recoverable case; re-raise (`RAISE;`) so Postgres rolls back the transaction.
  - In TypeScript, `@supabase/supabase-js` returns `{ data, error }` instead of throwing—always inspect `error` on every `.from(...)` and `.rpc(...)` call and surface or handle it explicitly.
- **RLS & Safe `SECURITY DEFINER` Functions:** Keep Row Level Security (RLS) enabled on public tables. When a multi-table RPC requires `SECURITY DEFINER`, always pin `SET search_path = public` and explicitly validate caller identity/permissions (`auth.uid()` / role checks) inside the function.

---

## 2. Supabase & Postgres Query Performance and Indexing Rules

**Applies to:** `frontend/src/**/*.{ts,tsx}`, `backend/functions/**/*.ts`, `database/migrations/**/*.sql`, `database/sql/**/*.sql`

Optimize database code for query performance and low write overhead, not just readability.

### 2.1 Query Shape & Fetch Discipline

- **Prevent Over-Fetching:** Never write `SELECT *` in raw SQL or `.select('*')` / bare `.select()` in Supabase queries. Always specify the exact columns needed for the current view or logic (e.g., `.select('id, name, status')`), including inside embedded foreign-key relations.
- **Limit Nesting Depth:** Keep PostgREST embedded relation nesting to **at most 2 levels**. When deeper data is needed, split into separate targeted queries or use a Postgres RPC / view with CTEs (`WITH ...`).
- **Eliminate N+1 Queries:** Never run `supabase.from(...)` or `supabase.rpc(...)` queries inside `for`, `map`, `forEach`, or `Promise.all` loops over rows. Batch lookups using `.in('id', ids)` (Supabase client) or `= ANY($1)` / `IN (...)` (SQL).
- **Enforce Pagination:** Every list query MUST bound result size with `.range(from, to)` or `.limit(n)` (or keyset/cursor pagination via `.gt('id', cursor).order('id').limit(n)`). Exceptions only for small static catalogs (e.g., `association_options`, `guarantor_relationship_options`) or explicitly ID-bounded batch lookups (`.in('id', ids)` with a capped input array).
- **Avoid Unnecessary Exact Counts:** Only pass `{ count: 'exact' }` when an exact total is required by the UI; omit `count` or use `'planned'` / `'estimated'` on growing tables.

### 2.2 Relation & Join Strategy

- Use PostgREST inner joins (`relation!inner(...)`) only when filtering parent rows by related-table conditions; for large 1-to-many reads, prefer separate targeted queries or a Postgres RPC with CTEs to avoid oversized payloads and redundant parent-row duplication.
- Always ensure foreign-key columns used in joins and RLS policy checks are indexed—Postgres does **not** automatically create indexes on foreign keys.

### 2.3 Index-Aware Filtering & Read/Write Trade-off

- **Check Indexes Before Querying:** Whenever adding or changing a filter (`.eq()`, `.in()`, `.gte()`/`.lte()`, `WHERE`), sort (`.order()`, `ORDER BY`), `JOIN`, or RLS policy predicate, check existing schemas and migrations in `database/migrations/` and `database/sql/`. If filtered or sorted columns on growing tables (or RLS predicate columns like `user_id`) are not covered by an index, flag it and propose a migration.
- **Prefer Composite Indexes Over Many Single-Column Indexes:** Every index slows down `INSERT`, `UPDATE`, and `DELETE`. Combine frequently co-queried columns into one composite index (`CREATE INDEX idx_<table>_<cols> ON public.<table> (col_a, col_b, col_c);`) ordered to match equality filters first, then range/sort columns (`WHERE col_a = ... AND col_b = ... ORDER BY col_c`). Use partial indexes (`WHERE status = 'pending'`) for hot subsets such as notification queues.
- **Avoid Low-Value Indexes:** Do not add standalone indexes on low-cardinality columns (booleans, tiny enums) or high-churn columns unless backed by a composite or partial index.
- **Verify with `EXPLAIN ANALYZE`:** Before adding a new index migration, provide the representative SQL and an `EXPLAIN (ANALYZE, BUFFERS)` command so a sequential scan (`Seq Scan`) is confirmed on realistic data before paying the write penalty.

---

## 3. React & TypeScript `useEffect` Guardrails

**Applies to:** `**/*.tsx`

1. **Avoid `useEffect` by default:** Never use `useEffect` to derive state, transform data, or respond to user events.
2. **Derive state during render:** Compute values directly in the component body using typed `const` variables (or `useMemo` only for genuinely expensive calculations). Never mirror props into `useState`.
3. **Use Event Handlers:** Execute side effects triggered by user interactions inside properly typed event handlers (`React.MouseEvent<HTMLButtonElement>`, `React.FormEvent<HTMLFormElement>`), never inside an effect.
4. **Reset state with `key`:** To reset component state when a prop ID changes, pass a `key={id}` prop to the component instead of syncing state inside `useEffect`.
5. **Data Fetching:** Do not fetch data inside `useEffect`. Use the project's data-fetching library (e.g., TanStack Query, SWR) or framework server components/loaders.
6. **External Sync Only:** Only use `useEffect` when synchronizing with external, non-React systems (e.g., WebSockets, `ResizeObserver`, third-party DOM widgets). Always return a cleanup function and maintain strict TypeScript types without `any`.
