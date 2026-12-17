import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card';
import { Checkbox } from '../ui/checkbox';
import { Label } from '../ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Badge } from '../ui/badge';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Copy,
  DollarSign,
  ExternalLink,
  Info,
  Loader2,
  Receipt,
  Users,
  Wallet,
} from 'lucide-react';
import type {
  LoanRecipient,
  MonthlyAssociationStat,
  MonthlyPaymentLedgerRow,
  MonthlySummaryResponse,
} from '../types/studyLoan';
import { STUDY_LOAN_BUCKET } from '../types/studyLoan';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import {
  escapeTsvCell,
  fetchMonthlyLoanPayments,
  fetchMonthlyLoanPaymentSummary,
} from '../lib/loanPaymentsApi';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const LEDGER_PAGE_SIZE = 50;

function formatCompactRm(amount: number): string {
  if (amount <= 0) return '—';
  if (amount >= 1000) {
    const k = amount / 1000;
    return `${k >= 10 ? k.toFixed(0) : k.toFixed(1)}k`;
  }
  return String(amount);
}

function buildAssociationBreakdownTsv(rows: MonthlyAssociationStat[], periodLabel: string): string {
  const header = ['Association', 'Collected (RM)', 'Payments', 'Students', 'Share (%)'];
  const lines = [
    header.join('\t'),
    ...rows.map((row) =>
      [
        escapeTsvCell(row.association),
        String(row.total_collected),
        String(row.payment_count),
        String(row.student_count),
        `${row.share_pct.toFixed(1)}%`,
      ].join('\t'),
    ),
  ];
  return `Monthly collection by association — ${periodLabel}\n${lines.join('\n')}`;
}

function buildLedgerTsv(rows: MonthlyPaymentLedgerRow[], periodLabel: string): string {
  const header = ['Payment Date', 'Name (English)', 'Name (Chinese)', 'Association', 'Amount (RM)', 'Type'];
  const lines = [
    header.join('\t'),
    ...rows.map((row) =>
      [
        escapeTsvCell(row.payment_date),
        escapeTsvCell(row.full_name_en),
        escapeTsvCell(row.full_name_zh),
        escapeTsvCell(row.association),
        String(row.amount),
        row.is_opening_balance ? 'Opening balance' : 'Repayment',
      ].join('\t'),
    ),
  ];
  return `Dated loan payments — ${periodLabel}\n${lines.join('\n')}`;
}

interface LoanMonthlySummarySectionProps {
  recipients: LoanRecipient[];
  associationFilter: string;
  onSelectAssociation: (association: string) => void;
  onOpenRecipientPayments?: (recipient: LoanRecipient) => void;
  refreshKey?: number;
}

export function LoanMonthlySummarySection({
  recipients,
  associationFilter,
  onSelectAssociation,
  onOpenRecipientPayments,
  refreshKey = 0,
}: LoanMonthlySummarySectionProps) {
  const now = new Date();
  const [selectedYear, setSelectedYear] = useState<number>(now.getFullYear());
  const [selectedMonth, setSelectedMonth] = useState<number>(now.getMonth() + 1);
  const [includeOpeningBalances, setIncludeOpeningBalances] = useState<boolean>(false);

  const [summary, setSummary] = useState<MonthlySummaryResponse | null>(null);
  const [ledger, setLedger] = useState<MonthlyPaymentLedgerRow[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const requestSeqRef = useRef<number>(0);

  const recipientById = useMemo(() => {
    const map = new Map<string, LoanRecipient>();
    for (const r of recipients) {
      map.set(r.id, r);
    }
    return map;
  }, [recipients]);

  const loadPeriodData = useCallback(
    async (year: number, month: number, association: string, includeOb: boolean) => {
      const seq = ++requestSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const [summaryData, ledgerRows] = await Promise.all([
          fetchMonthlyLoanPaymentSummary(
            { year, month, association, includeOpeningBalances: includeOb },
            recipients,
          ),
          fetchMonthlyLoanPayments(
            { year, month, association, includeOpeningBalances: includeOb, limit: LEDGER_PAGE_SIZE, offset: 0 },
            recipients,
          ),
        ]);
        if (seq !== requestSeqRef.current) return;
        setSummary(summaryData);
        setLedger(ledgerRows);
      } catch (err: unknown) {
        if (seq !== requestSeqRef.current) return;
        const message = err instanceof Error ? err.message : 'Failed to load monthly summary.';
        setError(message);
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [recipients],
  );

  // Sync with Supabase RPCs when entering Monthly mode or when external props (filter / refreshKey) change
  useEffect(() => {
    loadPeriodData(selectedYear, selectedMonth, associationFilter, includeOpeningBalances);
  }, [loadPeriodData, selectedYear, selectedMonth, associationFilter, includeOpeningBalances, refreshKey]);

  const handlePrevMonth = () => {
    if (selectedMonth === 1) {
      setSelectedYear((y) => Math.max(2000, y - 1));
      setSelectedMonth(12);
    } else {
      setSelectedMonth((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (selectedMonth === 12) {
      setSelectedYear((y) => Math.min(2100, y + 1));
      setSelectedMonth(1);
    } else {
      setSelectedMonth((m) => m + 1);
    }
  };

  const handleLoadMore = async () => {
    if (loadingMore || loading) return;
    setLoadingMore(true);
    setError(null);
    try {
      const nextRows = await fetchMonthlyLoanPayments(
        {
          year: selectedYear,
          month: selectedMonth,
          association: associationFilter,
          includeOpeningBalances,
          limit: LEDGER_PAGE_SIZE,
          offset: ledger.length,
        },
        recipients,
      );
      setLedger((prev) => {
        const seen = new Set(prev.map((r) => r.payment_id));
        const merged = [...prev];
        for (const row of nextRows) {
          if (!seen.has(row.payment_id)) merged.push(row);
        }
        return merged;
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Could not load more payments.';
      setError(message);
    } finally {
      setLoadingMore(false);
    }
  };

  const openReceipt = async (path: string | null) => {
    if (!path) return;
    if (isSupabaseConfigured() && supabase) {
      const { data, error: signErr } = await supabase.storage.from(STUDY_LOAN_BUCKET).createSignedUrl(path, 3600);
      if (signErr || !data?.signedUrl) {
        alert('Unable to open receipt.');
        return;
      }
      window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
    } else {
      alert('Receipt stored in Supabase; configure Supabase to view.');
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      alert(`${label} copied to clipboard. You can paste into email or Excel.`);
    } catch {
      alert('Could not copy. Select and copy the table manually.');
    }
  };

  const periodLabel = `${MONTH_NAMES[selectedMonth - 1]} ${selectedYear}`;
  const availableYears = useMemo(() => {
    const set = new Set<number>(summary?.available_years ?? [selectedYear, new Date().getFullYear()]);
    set.add(selectedYear);
    return Array.from(set).sort((a, b) => b - a);
  }, [summary?.available_years, selectedYear]);

  const yearlyMonths = useMemo(
    () =>
      summary?.yearly_months ??
      Array.from({ length: 12 }, (_, i) => ({ month: i + 1, total_collected: 0, payment_count: 0 })),
    [summary?.yearly_months],
  );

  const maxYearlyAmount = useMemo(
    () => Math.max(...yearlyMonths.map((m) => m.total_collected), 1),
    [yearlyMonths],
  );

  const yearlyTotal = useMemo(
    () => yearlyMonths.reduce((sum, m) => sum + m.total_collected, 0),
    [yearlyMonths],
  );

  const ledgerTotalCount = ledger[0]?.total_count ?? summary?.payment_count ?? 0;
  const hasMoreLedger = ledger.length < ledgerTotalCount;

  const hasExcludedNotice =
    summary !== null &&
    (summary.excluded_opening_balance_count > 0 || summary.undated_payment_count > 0);

  return (
    <div className="space-y-6">
      {/* Period picker & opening balance toggle */}
      <Card className="border-slate-200/80 shadow-sm">
        <CardContent className="pt-6 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 text-sm font-medium text-slate-700 mr-1">
                <Calendar className="w-4 h-4 text-indigo-600" />
                <span>Period:</span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handlePrevMonth}
                aria-label="Previous month"
                className="bg-white h-9 w-9 p-0"
              >
                <ChevronLeft className="w-4 h-4" />
              </Button>

              <Select
                value={String(selectedMonth)}
                onValueChange={(v) => setSelectedMonth(Number(v))}
              >
                <SelectTrigger className="w-[140px] bg-white" aria-label="Select month">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" className="max-h-[min(24rem,70vh)]">
                  {MONTH_NAMES.map((label, index) => (
                    <SelectItem key={label} value={String(index + 1)}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select
                value={String(selectedYear)}
                onValueChange={(v) => setSelectedYear(Number(v))}
              >
                <SelectTrigger className="w-[104px] bg-white" aria-label="Select year">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" className="max-h-[min(24rem,70vh)]">
                  {availableYears.map((yr) => (
                    <SelectItem key={yr} value={String(yr)}>
                      {yr}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleNextMonth}
                aria-label="Next month"
                className="bg-white h-9 w-9 p-0"
              >
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>

            <div className="flex items-center gap-2">
              <Checkbox
                id="include-opening-balances"
                checked={includeOpeningBalances}
                onCheckedChange={(checked) => setIncludeOpeningBalances(Boolean(checked))}
              />
              <Label
                htmlFor="include-opening-balances"
                className="text-sm font-normal text-slate-700 cursor-pointer select-none"
              >
                Include opening balances
              </Label>
            </div>
          </div>

          {hasExcludedNotice && summary && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2">
              <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
              <div className="space-y-0.5">
                {summary.excluded_opening_balance_count > 0 && (
                  <p>
                    <strong>{summary.excluded_opening_balance_count}</strong> opening-balance{' '}
                    {summary.excluded_opening_balance_count === 1 ? 'entry' : 'entries'} (RM{' '}
                    {summary.excluded_opening_balance_amount.toLocaleString()}) in {periodLabel} excluded by default.
                    Check &quot;Include opening balances&quot; to include them.
                  </p>
                )}
                {summary.undated_payment_count > 0 && (
                  <p>
                    <strong>{summary.undated_payment_count}</strong> undated{' '}
                    {summary.undated_payment_count === 1 ? 'payment' : 'payments'} (RM{' '}
                    {summary.undated_payment_amount.toLocaleString()}) have no payment date and are excluded from
                    monthly totals. Open a student&apos;s Payments page to backfill dates.
                  </p>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800 flex flex-wrap items-center justify-between gap-3">
          <span>Could not load monthly summary: {error}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="bg-white border-red-300 text-red-800 hover:bg-red-100"
            onClick={() =>
              loadPeriodData(selectedYear, selectedMonth, associationFilter, includeOpeningBalances)
            }
          >
            Retry
          </Button>
        </div>
      )}

      {loading && !summary ? (
        <Card className="border-slate-200/80 shadow-sm">
          <CardContent className="py-16 flex items-center justify-center gap-2 text-slate-500 text-sm">
            <Loader2 className="w-5 h-5 animate-spin text-indigo-600" />
            <span>Loading monthly collections for {periodLabel}...</span>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Card className="border-emerald-100 bg-gradient-to-br from-emerald-50 to-white shadow-sm">
              <CardHeader className="pb-2">
                <CardDescription className="text-emerald-800/80 flex items-center gap-1.5">
                  <Wallet className="w-4 h-4" /> Collected ({MONTH_SHORT[selectedMonth - 1]} {selectedYear})
                </CardDescription>
                <CardTitle className="text-2xl text-emerald-900 tabular-nums">
                  RM {(summary?.total_collected ?? 0).toLocaleString()}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card className="border-blue-100 bg-gradient-to-br from-blue-50 to-white shadow-sm">
              <CardHeader className="pb-2">
                <CardDescription className="text-blue-800/80 flex items-center gap-1.5">
                  <Receipt className="w-4 h-4" /> Payments recorded
                </CardDescription>
                <CardTitle className="text-2xl text-blue-900 tabular-nums">
                  {(summary?.payment_count ?? 0).toLocaleString()}
                </CardTitle>
              </CardHeader>
            </Card>
            <Card className="border-violet-100 bg-gradient-to-br from-violet-50 to-white shadow-sm">
              <CardHeader className="pb-2">
                <CardDescription className="text-violet-800/80 flex items-center gap-1.5">
                  <Users className="w-4 h-4" /> Students paid
                </CardDescription>
                <CardTitle className="text-2xl text-violet-900 tabular-nums">
                  {(summary?.student_count ?? 0).toLocaleString()}
                </CardTitle>
              </CardHeader>
            </Card>
          </div>

          {/* 12-Month Yearly Overview Strip */}
          <Card className="border-slate-200/80 shadow-sm">
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-lg">{selectedYear} monthly collection overview</CardTitle>
                  <CardDescription>
                    Click any month to inspect its breakdown · Year total:{' '}
                    <strong className="text-slate-800 tabular-nums">RM {yearlyTotal.toLocaleString()}</strong>
                  </CardDescription>
                </div>
                {loading && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Updating...
                  </span>
                )}
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <div className="grid grid-cols-12 gap-1.5 min-w-[600px]">
                {yearlyMonths.map((item) => {
                  const isSelected = item.month === selectedMonth;
                  const heightPct =
                    item.total_collected > 0
                      ? Math.max(12, Math.round((item.total_collected / maxYearlyAmount) * 100))
                      : 0;
                  return (
                    <button
                      key={item.month}
                      type="button"
                      onClick={() => setSelectedMonth(item.month)}
                      title={`${MONTH_NAMES[item.month - 1]} ${selectedYear}: RM ${item.total_collected.toLocaleString()} (${item.payment_count} payment${item.payment_count === 1 ? '' : 's'})`}
                      className={`flex flex-col items-center rounded-lg px-1.5 py-2 transition-colors border ${
                        isSelected
                          ? 'border-indigo-600 bg-indigo-50/80 ring-1 ring-indigo-600'
                          : 'border-slate-100 bg-slate-50/60 hover:bg-slate-100/80'
                      }`}
                    >
                      <span className="text-[11px] font-medium text-slate-600 tabular-nums mb-1.5">
                        {formatCompactRm(item.total_collected)}
                      </span>
                      <div className="w-full h-16 flex items-end justify-center">
                        <div
                          className={`w-5 rounded-t-sm transition-all ${
                            isSelected
                              ? 'bg-indigo-600'
                              : item.total_collected > 0
                                ? 'bg-emerald-500'
                                : 'bg-slate-200'
                          }`}
                          style={{ height: `${heightPct || 4}%` }}
                        />
                      </div>
                      <span
                        className={`mt-1.5 text-xs ${
                          isSelected ? 'font-bold text-indigo-700' : 'text-slate-600'
                        }`}
                      >
                        {MONTH_SHORT[item.month - 1]}
                      </span>
                    </button>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          {/* Empty state vs Breakdown + Ledger */}
          {(summary?.payment_count ?? 0) === 0 ? (
            <Card className="border-slate-200/80 shadow-sm">
              <CardContent className="py-12 text-center space-y-3">
                <p className="text-slate-700 font-medium">
                  No dated payments recorded for {periodLabel}
                  {associationFilter !== 'all' ? ` in ${associationFilter}` : ''}.
                </p>
                <p className="text-sm text-slate-500 max-w-md mx-auto">
                  Select another month from the {selectedYear} overview above, or record/backfill payment dates under
                  a student&apos;s Payments page.
                </p>
                {associationFilter !== 'all' && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onSelectAssociation('all')}
                  >
                    Show all associations
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : (
            <>
              {/* Per-association monthly breakdown */}
              <Card className="border-slate-200/80 shadow-sm">
                <CardHeader className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 space-y-0">
                  <div>
                    <CardTitle className="text-lg">
                      Collected by association · {periodLabel}
                    </CardTitle>
                    <CardDescription>
                      Money collected per affiliate association from dated repayments
                    </CardDescription>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0 gap-1.5"
                    onClick={() =>
                      copyText(
                        buildAssociationBreakdownTsv(summary?.by_association ?? [], periodLabel),
                        'Monthly association breakdown',
                      )
                    }
                  >
                    <Copy className="w-4 h-4" />
                    Copy breakdown
                  </Button>
                </CardHeader>
                <CardContent className="space-y-4">
                  {(summary?.by_association ?? []).map((row) => (
                    <div
                      key={row.association}
                      className="rounded-xl border border-slate-100 bg-white p-4 shadow-sm space-y-2"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          {associationFilter === 'all' ? (
                            <button
                              type="button"
                              onClick={() => onSelectAssociation(row.association)}
                              className="font-semibold text-slate-900 hover:text-indigo-700 hover:underline text-left"
                              title={`Filter to ${row.association}`}
                            >
                              {row.association}
                            </button>
                          ) : (
                            <h3 className="font-semibold text-slate-900">{row.association}</h3>
                          )}
                          <p className="text-xs text-slate-500">
                            {row.payment_count} payment{row.payment_count === 1 ? '' : 's'} · {row.student_count}{' '}
                            student{row.student_count === 1 ? '' : 's'}
                          </p>
                        </div>
                        <div className="text-right">
                          <div className="font-semibold text-emerald-800 tabular-nums">
                            RM {row.total_collected.toLocaleString()}
                          </div>
                          <div className="text-xs text-slate-500 tabular-nums">
                            {row.share_pct.toFixed(1)}% of month
                          </div>
                        </div>
                      </div>
                      <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-emerald-500 transition-all"
                          style={{ width: `${Math.min(100, Math.max(2, row.share_pct))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>

              {/* Itemized Dated Payment Ledger */}
              <Card className="border-indigo-100 shadow-sm ring-1 ring-indigo-100/80">
                <CardHeader className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 space-y-0">
                  <div>
                    <CardTitle className="text-lg">
                      Dated payments · {periodLabel} ({ledgerTotalCount})
                    </CardTitle>
                    <CardDescription>
                      Individual payment entries tracked by payment date. Click Payments to view or edit a student&apos;s
                      billing history.
                    </CardDescription>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0 gap-1.5"
                    onClick={() => copyText(buildLedgerTsv(ledger, periodLabel), 'Dated payment list')}
                  >
                    <Copy className="w-4 h-4" />
                    Copy payments
                  </Button>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="overflow-x-auto -mx-2 px-2 sm:mx-0 sm:px-0">
                    <table className="w-full text-sm text-left border-collapse min-w-[680px]">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-600 text-xs uppercase tracking-wide">
                          <th className="py-2 pr-3 font-medium">Payment Date</th>
                          <th className="py-2 pr-3 font-medium">Student</th>
                          <th className="py-2 pr-3 font-medium">Association</th>
                          <th className="py-2 pr-3 font-medium text-right">Amount</th>
                          <th className="py-2 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {ledger.map((row) => {
                          const recipientObj = recipientById.get(row.recipient_id);
                          return (
                            <tr key={row.payment_id} className="border-b border-slate-100 hover:bg-slate-50/80">
                              <td className="py-2.5 pr-3 whitespace-nowrap tabular-nums text-slate-700">
                                {row.payment_date}
                              </td>
                              <td className="py-2.5 pr-3">
                                <div className="font-medium text-slate-900 flex items-center gap-1.5 flex-wrap">
                                  <span>{row.full_name_en}</span>
                                  {row.is_opening_balance && (
                                    <Badge
                                      variant="outline"
                                      className="text-[10px] font-normal bg-slate-100 text-slate-700 border-slate-300"
                                    >
                                      Opening balance
                                    </Badge>
                                  )}
                                </div>
                                {row.full_name_zh?.trim() && (
                                  <div className="text-xs text-slate-500">{row.full_name_zh.trim()}</div>
                                )}
                              </td>
                              <td className="py-2.5 pr-3 text-slate-600 max-w-[14rem] truncate" title={row.association}>
                                {row.association}
                              </td>
                              <td className="py-2.5 pr-3 text-right font-semibold text-emerald-800 whitespace-nowrap tabular-nums">
                                RM {row.amount.toLocaleString()}
                              </td>
                              <td className="py-2.5 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  {row.receipt_path && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-7 px-2 text-xs"
                                      onClick={() => openReceipt(row.receipt_path)}
                                    >
                                      <ExternalLink className="w-3 h-3 mr-1" />
                                      Receipt
                                    </Button>
                                  )}
                                  {onOpenRecipientPayments && recipientObj && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-7 px-2 text-xs"
                                      onClick={() => onOpenRecipientPayments(recipientObj)}
                                    >
                                      <DollarSign className="w-3 h-3 mr-1" />
                                      Payments
                                    </Button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 pt-1">
                    <span>
                      Showing {ledger.length} of {ledgerTotalCount} payment{ledgerTotalCount === 1 ? '' : 's'}
                    </span>
                    {hasMoreLedger && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={loadingMore}
                        onClick={handleLoadMore}
                      >
                        {loadingMore ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                            Loading...
                          </>
                        ) : (
                          'Load more'
                        )}
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            </>
          )}
        </>
      )}
    </div>
  );
}
