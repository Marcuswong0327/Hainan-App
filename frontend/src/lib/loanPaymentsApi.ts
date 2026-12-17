import { supabase, isSupabaseConfigured } from './supabase';
import type {
  LoanPaymentRow,
  LoanRecipient,
  MonthlyAssociationStat,
  MonthlyPaymentLedgerRow,
  MonthlySummaryResponse,
  PaymentMutationResult,
  YearlyMonthStat,
} from '../types/studyLoan';

export const OPENING_BALANCE_PREFIX = 'Opening balance';

export function isOpeningBalanceNote(notes: string | null | undefined): boolean {
  return /^opening balance/i.test((notes ?? '').trim());
}

/**
 * Sanitize a single TSV cell: strip tabs/newlines and neutralize spreadsheet
 * formula prefixes (`=`, `+`, `-`, `@`) when pasted into Excel.
 */
export function escapeTsvCell(value: string | number | null | undefined): string {
  const raw = String(value ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  if (!raw) return '—';
  if (/^[=+\-@]/.test(raw) && !/^-\d+(\.\d+)?$/.test(raw)) {
    return `'${raw}`;
  }
  return raw;
}

interface LocalPaymentRecord {
  id: string;
  recipientId: string;
  amount: number;
  paymentDate?: string | null;
  paidAt: string;
  updatedAt?: string | null;
  receiptName?: string;
  notes?: string | null;
  idempotencyKey?: string | null;
}

function readLocalPayments(): LocalPaymentRecord[] {
  try {
    const parsed = JSON.parse(localStorage.getItem('myHainanLoanPayments') || '[]');
    return Array.isArray(parsed) ? (parsed as LocalPaymentRecord[]) : [];
  } catch {
    return [];
  }
}

function writeLocalPayments(rows: LocalPaymentRecord[]): void {
  localStorage.setItem('myHainanLoanPayments', JSON.stringify(rows));
}

function readLocalRecipients(): LoanRecipient[] {
  try {
    const parsed = JSON.parse(localStorage.getItem('myHainanLoanRecipients') || '[]');
    return Array.isArray(parsed) ? (parsed as LoanRecipient[]) : [];
  } catch {
    return [];
  }
}

function writeLocalRecipients(rows: LoanRecipient[]): void {
  localStorage.setItem('myHainanLoanRecipients', JSON.stringify(rows));
}

function sortPaymentRowsDesc(rows: LoanPaymentRow[]): LoanPaymentRow[] {
  return [...rows].sort((a, b) => {
    const da = a.payment_date || '';
    const db = b.payment_date || '';
    if (da !== db) {
      if (!da) return 1;
      if (!db) return -1;
      return db.localeCompare(da);
    }
    return (b.paid_at || '').localeCompare(a.paid_at || '');
  });
}

function normalizeMutationRow(raw: Record<string, unknown>): PaymentMutationResult {
  const statusVal = raw.recipient_status === 'completed' ? 'completed' : 'active';
  return {
    payment_id: String(raw.payment_id),
    recipient_id: String(raw.recipient_id),
    amount: Number(raw.amount ?? 0),
    payment_date: raw.payment_date ? String(raw.payment_date) : null,
    paid_at: String(raw.paid_at ?? new Date().toISOString()),
    updated_at: String(raw.updated_at ?? raw.paid_at ?? new Date().toISOString()),
    receipt_path: raw.receipt_path ? String(raw.receipt_path) : null,
    notes: raw.notes ? String(raw.notes) : null,
    recipient_total_paid: Number(raw.recipient_total_paid ?? 0),
    recipient_status: statusVal,
    recipient_updated_at: String(raw.recipient_updated_at ?? new Date().toISOString()),
  };
}

export async function fetchRecipientPayments(recipientId: string): Promise<LoanPaymentRow[]> {
  if (isSupabaseConfigured() && supabase) {
    const { data, error } = await supabase
      .from('study_loan_payments')
      .select('id, recipient_id, amount, paid_at, payment_date, receipt_path, notes, updated_at')
      .eq('recipient_id', recipientId)
      .order('payment_date', { ascending: false, nullsFirst: false })
      .order('paid_at', { ascending: false })
      .limit(200);

    if (error) {
      throw new Error(error.message || 'Failed to load payment history.');
    }

    const rows: LoanPaymentRow[] = (data ?? []).map((p) => ({
      id: String(p.id),
      recipient_id: String(p.recipient_id),
      amount: Number(p.amount ?? 0),
      paid_at: String(p.paid_at ?? ''),
      payment_date: p.payment_date ? String(p.payment_date) : null,
      updated_at: p.updated_at ? String(p.updated_at) : null,
      receipt_path: p.receipt_path ? String(p.receipt_path) : null,
      notes: p.notes ? String(p.notes) : null,
    }));

    return sortPaymentRowsDesc(rows);
  }

  const localRows: LoanPaymentRow[] = readLocalPayments()
    .filter((p) => p.recipientId === recipientId)
    .map((p) => ({
      id: p.id,
      recipient_id: p.recipientId,
      amount: Number(p.amount ?? 0),
      paid_at: p.paidAt,
      payment_date: p.paymentDate ?? null,
      updated_at: p.updatedAt ?? p.paidAt,
      receipt_path: null,
      notes: p.notes ?? null,
    }));

  return sortPaymentRowsDesc(localRows);
}

export interface RecordLoanPaymentParams {
  recipientId: string;
  amount: number;
  paymentDate: string;
  receiptPath: string | null;
  notes?: string | null;
  idempotencyKey: string;
}

export async function recordLoanPayment(params: RecordLoanPaymentParams): Promise<PaymentMutationResult> {
  if (isSupabaseConfigured() && supabase) {
    const { data, error } = await supabase.rpc('record_loan_payment', {
      p_recipient_id: params.recipientId,
      p_amount: params.amount,
      p_payment_date: params.paymentDate,
      p_receipt_path: params.receiptPath,
      p_notes: params.notes ?? null,
      p_idempotency_key: params.idempotencyKey,
    });

    if (error) {
      throw new Error(error.message || 'Failed to record payment.');
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row !== 'object') {
      throw new Error('Unexpected empty response when recording payment.');
    }
    return normalizeMutationRow(row as Record<string, unknown>);
  }

  const payments = readLocalPayments();
  const existing = payments.find((p) => p.idempotencyKey && p.idempotencyKey === params.idempotencyKey);
  const now = new Date().toISOString();
  let target = existing;
  if (!target) {
    target = {
      id: crypto.randomUUID(),
      recipientId: params.recipientId,
      amount: params.amount,
      paymentDate: params.paymentDate,
      paidAt: now,
      updatedAt: now,
      notes: params.notes ?? null,
      idempotencyKey: params.idempotencyKey,
    };
    payments.push(target);
    writeLocalPayments(payments);
  }

  const totalPaid = payments
    .filter((p) => p.recipientId === params.recipientId)
    .reduce((sum, p) => sum + Number(p.amount || 0), 0);

  const recipients = readLocalRecipients();
  const idx = recipients.findIndex((r) => r.id === params.recipientId);
  let status: 'active' | 'completed' = 'active';
  if (idx !== -1) {
    status = totalPaid >= recipients[idx].loan_amount ? 'completed' : 'active';
    recipients[idx] = {
      ...recipients[idx],
      total_paid: totalPaid,
      status,
      updated_at: now,
    };
    writeLocalRecipients(recipients);
  }

  return {
    payment_id: target.id,
    recipient_id: params.recipientId,
    amount: target.amount,
    payment_date: target.paymentDate ?? null,
    paid_at: target.paidAt,
    updated_at: target.updatedAt ?? target.paidAt,
    receipt_path: null,
    notes: target.notes ?? null,
    recipient_total_paid: totalPaid,
    recipient_status: status,
    recipient_updated_at: now,
  };
}

export interface UpdateLoanPaymentParams {
  paymentId: string;
  paymentDate: string;
  amount: number;
}

export async function updateLoanPayment(params: UpdateLoanPaymentParams): Promise<PaymentMutationResult> {
  if (isSupabaseConfigured() && supabase) {
    const { data, error } = await supabase.rpc('update_loan_payment', {
      p_payment_id: params.paymentId,
      p_payment_date: params.paymentDate,
      p_amount: params.amount,
    });

    if (error) {
      throw new Error(error.message || 'Failed to update payment.');
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row !== 'object') {
      throw new Error('Unexpected empty response when updating payment.');
    }
    return normalizeMutationRow(row as Record<string, unknown>);
  }

  const payments = readLocalPayments();
  const payIdx = payments.findIndex((p) => p.id === params.paymentId);
  if (payIdx === -1) {
    throw new Error('Payment not found.');
  }

  const now = new Date().toISOString();
  const updatedPay: LocalPaymentRecord = {
    ...payments[payIdx],
    paymentDate: params.paymentDate,
    amount: params.amount,
    updatedAt: now,
  };
  payments[payIdx] = updatedPay;
  writeLocalPayments(payments);

  const recipientId = updatedPay.recipientId;
  const totalPaid = payments
    .filter((p) => p.recipientId === recipientId)
    .reduce((sum, p) => sum + Number(p.amount || 0), 0);

  const recipients = readLocalRecipients();
  const recIdx = recipients.findIndex((r) => r.id === recipientId);
  let status: 'active' | 'completed' = 'active';
  if (recIdx !== -1) {
    status = totalPaid >= recipients[recIdx].loan_amount ? 'completed' : 'active';
    recipients[recIdx] = {
      ...recipients[recIdx],
      total_paid: totalPaid,
      status,
      updated_at: now,
    };
    writeLocalRecipients(recipients);
  }

  return {
    payment_id: updatedPay.id,
    recipient_id: recipientId,
    amount: updatedPay.amount,
    payment_date: updatedPay.paymentDate ?? null,
    paid_at: updatedPay.paidAt,
    updated_at: now,
    receipt_path: null,
    notes: updatedPay.notes ?? null,
    recipient_total_paid: totalPaid,
    recipient_status: status,
    recipient_updated_at: now,
  };
}

export async function deleteLoanPayment(paymentId: string): Promise<PaymentMutationResult> {
  if (isSupabaseConfigured() && supabase) {
    const { data, error } = await supabase.rpc('delete_loan_payment', {
      p_payment_id: paymentId,
    });

    if (error) {
      throw new Error(error.message || 'Failed to delete payment.');
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row !== 'object') {
      throw new Error('Unexpected empty response when deleting payment.');
    }
    return normalizeMutationRow(row as Record<string, unknown>);
  }

  const payments = readLocalPayments();
  const target = payments.find((p) => p.id === paymentId);
  if (!target) {
    throw new Error('Payment not found.');
  }

  const remainingPayments = payments.filter((p) => p.id !== paymentId);
  writeLocalPayments(remainingPayments);

  const now = new Date().toISOString();
  const recipientId = target.recipientId;
  const totalPaid = remainingPayments
    .filter((p) => p.recipientId === recipientId)
    .reduce((sum, p) => sum + Number(p.amount || 0), 0);

  const recipients = readLocalRecipients();
  const recIdx = recipients.findIndex((r) => r.id === recipientId);
  let status: 'active' | 'completed' = 'active';
  if (recIdx !== -1) {
    status = totalPaid >= recipients[recIdx].loan_amount ? 'completed' : 'active';
    recipients[recIdx] = {
      ...recipients[recIdx],
      total_paid: totalPaid,
      status,
      updated_at: now,
    };
    writeLocalRecipients(recipients);
  }

  return {
    payment_id: target.id,
    recipient_id: recipientId,
    amount: target.amount,
    payment_date: target.paymentDate ?? null,
    paid_at: target.paidAt,
    updated_at: target.updatedAt ?? target.paidAt,
    receipt_path: null,
    notes: target.notes ?? null,
    recipient_total_paid: totalPaid,
    recipient_status: status,
    recipient_updated_at: now,
  };
}

export interface MonthlyQueryParams {
  year: number;
  month: number;
  association: string; // 'all' or exact association label
  includeOpeningBalances: boolean;
}

function parseDateYearMonth(dateStr: string | null | undefined): { year: number; month: number } | null {
  if (!dateStr) return null;
  const m = /^(\d{4})-(\d{2})-\d{2}/.exec(dateStr.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return null;
  return { year, month };
}

function normalizeAssoc(raw: string | null | undefined): string {
  return (raw || 'Unknown').trim() || 'Unknown';
}

export async function fetchMonthlyLoanPaymentSummary(
  params: MonthlyQueryParams,
  fallbackRecipients?: LoanRecipient[],
): Promise<MonthlySummaryResponse> {
  const assocParam = params.association === 'all' ? null : params.association;

  if (isSupabaseConfigured() && supabase) {
    const { data, error } = await supabase.rpc('get_monthly_loan_payment_summary', {
      p_year: params.year,
      p_month: params.month,
      p_association: assocParam,
      p_include_opening_balances: params.includeOpeningBalances,
    });

    if (error) {
      throw new Error(error.message || 'Failed to load monthly payment summary.');
    }

    const raw = (data ?? {}) as Partial<MonthlySummaryResponse>;
    return {
      year: Number(raw.year ?? params.year),
      month: Number(raw.month ?? params.month),
      total_collected: Number(raw.total_collected ?? 0),
      payment_count: Number(raw.payment_count ?? 0),
      student_count: Number(raw.student_count ?? 0),
      by_association: Array.isArray(raw.by_association)
        ? raw.by_association.map((row) => ({
            association: String(row.association ?? 'Unknown'),
            total_collected: Number(row.total_collected ?? 0),
            payment_count: Number(row.payment_count ?? 0),
            student_count: Number(row.student_count ?? 0),
            share_pct: Number(row.share_pct ?? 0),
          }))
        : [],
      yearly_months: Array.isArray(raw.yearly_months)
        ? raw.yearly_months.map((row) => ({
            month: Number(row.month),
            total_collected: Number(row.total_collected ?? 0),
            payment_count: Number(row.payment_count ?? 0),
          }))
        : Array.from({ length: 12 }, (_, i) => ({ month: i + 1, total_collected: 0, payment_count: 0 })),
      excluded_opening_balance_count: Number(raw.excluded_opening_balance_count ?? 0),
      excluded_opening_balance_amount: Number(raw.excluded_opening_balance_amount ?? 0),
      undated_payment_count: Number(raw.undated_payment_count ?? 0),
      undated_payment_amount: Number(raw.undated_payment_amount ?? 0),
      available_years: Array.isArray(raw.available_years) && raw.available_years.length > 0
        ? raw.available_years.map(Number)
        : [params.year],
    };
  }

  // LocalStorage fallback (exact parity with Postgres RPC)
  const recipients = fallbackRecipients ?? readLocalRecipients();
  const recipientById = new Map<string, LoanRecipient>();
  for (const r of recipients) recipientById.set(r.id, r);

  const localPayments = readLocalPayments();
  const yearsSet = new Set<number>([params.year, new Date().getFullYear()]);

  let totalCollected = 0;
  let paymentCount = 0;
  const studentIds = new Set<string>();
  const assocMap = new Map<string, { total: number; count: number; students: Set<string> }>();
  const yearlyBuckets: YearlyMonthStat[] = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1,
    total_collected: 0,
    payment_count: 0,
  }));

  let excludedObCount = 0;
  let excludedObAmount = 0;
  let undatedCount = 0;
  let undatedAmount = 0;

  for (const p of localPayments) {
    const recipient = recipientById.get(p.recipientId);
    if (!recipient) continue;
    const assoc = normalizeAssoc(recipient.association);
    const amount = Number(p.amount || 0);
    const isOb = isOpeningBalanceNote(p.notes);
    const parsed = parseDateYearMonth(p.paymentDate);

    if (parsed) {
      yearsSet.add(parsed.year);
    }

    if (assocParam && assoc !== assocParam) continue;

    if (!parsed) {
      if (params.includeOpeningBalances || !isOb) {
        undatedCount += 1;
        undatedAmount += amount;
      }
      continue;
    }

    if (!params.includeOpeningBalances && isOb) {
      if (parsed.year === params.year && parsed.month === params.month) {
        excludedObCount += 1;
        excludedObAmount += amount;
      }
      continue;
    }

    if (parsed.year === params.year) {
      const bucket = yearlyBuckets[parsed.month - 1];
      bucket.total_collected += amount;
      bucket.payment_count += 1;
    }

    if (parsed.year === params.year && parsed.month === params.month) {
      totalCollected += amount;
      paymentCount += 1;
      studentIds.add(p.recipientId);

      const cur = assocMap.get(assoc) ?? { total: 0, count: 0, students: new Set<string>() };
      cur.total += amount;
      cur.count += 1;
      cur.students.add(p.recipientId);
      assocMap.set(assoc, cur);
    }
  }

  const byAssociation: MonthlyAssociationStat[] = Array.from(assocMap.entries())
    .map(([association, v]) => ({
      association,
      total_collected: v.total,
      payment_count: v.count,
      student_count: v.students.size,
      share_pct: totalCollected > 0 ? Math.round((v.total / totalCollected) * 10000) / 100 : 0,
    }))
    .sort((a, b) => b.total_collected - a.total_collected || a.association.localeCompare(b.association));

  return {
    year: params.year,
    month: params.month,
    total_collected: totalCollected,
    payment_count: paymentCount,
    student_count: studentIds.size,
    by_association: byAssociation,
    yearly_months: yearlyBuckets,
    excluded_opening_balance_count: excludedObCount,
    excluded_opening_balance_amount: excludedObAmount,
    undated_payment_count: undatedCount,
    undated_payment_amount: undatedAmount,
    available_years: Array.from(yearsSet).sort((a, b) => b - a),
  };
}

export interface MonthlyLedgerParams extends MonthlyQueryParams {
  limit?: number;
  offset?: number;
}

export async function fetchMonthlyLoanPayments(
  params: MonthlyLedgerParams,
  fallbackRecipients?: LoanRecipient[],
): Promise<MonthlyPaymentLedgerRow[]> {
  const assocParam = params.association === 'all' ? null : params.association;
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 100);
  const offset = Math.max(params.offset ?? 0, 0);

  if (isSupabaseConfigured() && supabase) {
    const { data, error } = await supabase.rpc('get_monthly_loan_payments', {
      p_year: params.year,
      p_month: params.month,
      p_association: assocParam,
      p_include_opening_balances: params.includeOpeningBalances,
      p_limit: limit,
      p_offset: offset,
    });

    if (error) {
      throw new Error(error.message || 'Failed to load monthly payment ledger.');
    }

    return (Array.isArray(data) ? data : []).map((row) => ({
      payment_id: String(row.payment_id),
      recipient_id: String(row.recipient_id),
      payment_date: String(row.payment_date),
      paid_at: String(row.paid_at ?? ''),
      amount: Number(row.amount ?? 0),
      receipt_path: row.receipt_path ? String(row.receipt_path) : null,
      notes: row.notes ? String(row.notes) : null,
      is_opening_balance: Boolean(row.is_opening_balance),
      full_name_en: String(row.full_name_en ?? 'Unknown'),
      full_name_zh: row.full_name_zh ? String(row.full_name_zh) : null,
      association: String(row.association ?? 'Unknown'),
      total_count: Number(row.total_count ?? 0),
    }));
  }

  // LocalStorage fallback
  const recipients = fallbackRecipients ?? readLocalRecipients();
  const recipientById = new Map<string, LoanRecipient>();
  for (const r of recipients) recipientById.set(r.id, r);

  const matched: Omit<MonthlyPaymentLedgerRow, 'total_count'>[] = [];
  for (const p of readLocalPayments()) {
    const recipient = recipientById.get(p.recipientId);
    if (!recipient) continue;
    const assoc = normalizeAssoc(recipient.association);
    if (assocParam && assoc !== assocParam) continue;
    const parsed = parseDateYearMonth(p.paymentDate);
    if (!parsed || parsed.year !== params.year || parsed.month !== params.month) continue;
    const isOb = isOpeningBalanceNote(p.notes);
    if (!params.includeOpeningBalances && isOb) continue;

    matched.push({
      payment_id: p.id,
      recipient_id: p.recipientId,
      payment_date: p.paymentDate!,
      paid_at: p.paidAt,
      amount: Number(p.amount || 0),
      receipt_path: null,
      notes: p.notes ?? null,
      is_opening_balance: isOb,
      full_name_en: recipient.full_name_en || 'Unknown',
      full_name_zh: recipient.full_name_zh ?? null,
      association: assoc,
    });
  }

  matched.sort(
    (a, b) =>
      b.payment_date.localeCompare(a.payment_date) ||
      b.paid_at.localeCompare(a.paid_at) ||
      b.payment_id.localeCompare(a.payment_id),
  );

  const totalCount = matched.length;
  return matched.slice(offset, offset + limit).map((row) => ({
    ...row,
    total_count: totalCount,
  }));
}
