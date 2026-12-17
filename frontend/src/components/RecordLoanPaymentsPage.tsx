import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Badge } from '../ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { AlertTriangle, ArrowLeft, ExternalLink, Loader2, Pencil, Trash2 } from 'lucide-react';
import type { LoanPaymentRow, LoanRecipient, PaymentMutationResult } from '../types/studyLoan';
import { STUDY_LOAN_BUCKET } from '../types/studyLoan';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { validateUploadFile } from '../lib/fileValidation';
import {
  deleteLoanPayment,
  fetchRecipientPayments,
  isOpeningBalanceNote,
  recordLoanPayment,
  updateLoanPayment,
} from '../lib/loanPaymentsApi';

const MAX_PAYMENT_AMOUNT = 1_000_000;
const MIN_PAYMENT_DATE = '2000-01-01';

/** Today's date in the user's local timezone, formatted YYYY-MM-DD. */
function todayLocalISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatRecordedDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString();
  } catch {
    return iso;
  }
}

interface RecordLoanPaymentsPageProps {
  recipient: LoanRecipient;
  onBack: () => void;
  onTotalsUpdated?: (updated: LoanRecipient) => void;
}

export function RecordLoanPaymentsPage({ recipient, onBack, onTotalsUpdated }: RecordLoanPaymentsPageProps) {
  const [currentRecipient, setCurrentRecipient] = useState<LoanRecipient>(recipient);
  const [payments, setPayments] = useState<LoanPaymentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Add payment form state
  const [saving, setSaving] = useState(false);
  const [paymentDate, setPaymentDate] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const pendingIdempotencyKeyRef = useRef<string | null>(null);

  // Edit payment modal state
  const [editingPayment, setEditingPayment] = useState<LoanPaymentRow | null>(null);
  const [editPaymentDate, setEditPaymentDate] = useState('');
  const [editAmountInput, setEditAmountInput] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Delete payment modal state
  const [deletingPaymentId, setDeletingPaymentId] = useState<string | null>(null);
  const [pendingDeletePayment, setPendingDeletePayment] = useState<LoanPaymentRow | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');

  const loadPayments = useCallback(async () => {
    try {
      setLoading(true);
      setLoadError(null);
      const rows = await fetchRecipientPayments(recipient.id);
      setPayments(rows);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load payment history.');
    } finally {
      setLoading(false);
    }
  }, [recipient.id]);

  useEffect(() => {
    loadPayments();
  }, [loadPayments]);

  const applyMutationTotals = (result: PaymentMutationResult) => {
    const updatedRecipient: LoanRecipient = {
      ...currentRecipient,
      total_paid: result.recipient_total_paid,
      status: result.recipient_status,
      updated_at: result.recipient_updated_at,
    };
    setCurrentRecipient(updatedRecipient);
    onTotalsUpdated?.(updatedRecipient);
  };

  const openReceipt = async (path: string | null) => {
    if (!path) return;
    if (isSupabaseConfigured() && supabase) {
      const { data, error } = await supabase.storage.from(STUDY_LOAN_BUCKET).createSignedUrl(path, 3600);
      if (error || !data?.signedUrl) {
        alert('Unable to open receipt');
        return;
      }
      window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
    } else {
      alert('Receipt stored in Supabase; configure Supabase to view.');
    }
  };

  const handleSavePayment = async () => {
    if (!paymentDate.trim()) {
      alert('Select the payment date (when the student paid).');
      return;
    }
    if (paymentDate > todayLocalISO()) {
      alert('Payment date cannot be in the future.');
      return;
    }
    if (paymentDate < MIN_PAYMENT_DATE) {
      alert(`Payment date cannot be earlier than ${MIN_PAYMENT_DATE}.`);
      return;
    }
    const amount = Number(amountInput.trim());
    if (!amountInput.trim() || !Number.isInteger(amount) || amount <= 0) {
      alert('Enter a valid payment amount in whole Ringgit (e.g. 200).');
      return;
    }
    if (amount > MAX_PAYMENT_AMOUNT) {
      alert(`Payment amount cannot exceed RM ${MAX_PAYMENT_AMOUNT.toLocaleString()}.`);
      return;
    }
    if (receiptFile) {
      const fileError = validateUploadFile(receiptFile, 'Receipt');
      if (fileError) {
        alert(fileError);
        return;
      }
    }
    const remainingNow = Math.max(0, currentRecipient.loan_amount - currentRecipient.total_paid);
    if (
      amount > remainingNow &&
      !window.confirm(
        `This payment (RM ${amount.toLocaleString()}) is more than the remaining balance (RM ${remainingNow.toLocaleString()}). Record it anyway?`,
      )
    ) {
      return;
    }

    if (!pendingIdempotencyKeyRef.current) {
      pendingIdempotencyKeyRef.current = crypto.randomUUID();
    }
    const idempotencyKey = pendingIdempotencyKeyRef.current;

    let uploadedReceiptPath: string | null = null;
    try {
      setSaving(true);
      // External Storage upload runs strictly outside the Postgres transaction
      if (isSupabaseConfigured() && supabase && receiptFile) {
        const safeExt = receiptFile.name.split('.').pop() || 'bin';
        const path = `recipients/${recipient.id}/payments/${paymentDate}-${Date.now()}.${safeExt}`;
        const { error: uploadError } = await supabase.storage.from(STUDY_LOAN_BUCKET).upload(path, receiptFile, {
          upsert: true,
        });
        if (uploadError) throw uploadError;
        uploadedReceiptPath = path;
      }

      const result = await recordLoanPayment({
        recipientId: recipient.id,
        amount,
        paymentDate,
        receiptPath: uploadedReceiptPath,
        notes: null,
        idempotencyKey,
      });

      pendingIdempotencyKeyRef.current = null;
      setPaymentDate('');
      setAmountInput('');
      setReceiptFile(null);
      applyMutationTotals(result);
      await loadPayments();
    } catch (err: unknown) {
      // Compensating cleanup if DB RPC failed after receipt upload
      if (uploadedReceiptPath && isSupabaseConfigured() && supabase) {
        await supabase.storage.from(STUDY_LOAN_BUCKET).remove([uploadedReceiptPath]).catch(() => {});
      }
      alert(err instanceof Error ? err.message : 'Failed to record payment.');
    } finally {
      setSaving(false);
    }
  };

  const openEditPaymentDialog = (payment: LoanPaymentRow) => {
    setEditingPayment(payment);
    setEditPaymentDate(payment.payment_date ?? '');
    setEditAmountInput(String(payment.amount));
    setEditError(null);
  };

  const closeEditPaymentDialog = () => {
    if (savingEdit) return;
    setEditingPayment(null);
    setEditPaymentDate('');
    setEditAmountInput('');
    setEditError(null);
  };

  const handleSaveEditedPayment = async () => {
    if (!editingPayment) return;
    setEditError(null);

    if (!editPaymentDate.trim()) {
      setEditError('Please select a payment date.');
      return;
    }
    if (editPaymentDate > todayLocalISO()) {
      setEditError('Payment date cannot be in the future.');
      return;
    }
    if (editPaymentDate < MIN_PAYMENT_DATE) {
      setEditError(`Payment date cannot be earlier than ${MIN_PAYMENT_DATE}.`);
      return;
    }
    const nextAmount = Number(editAmountInput.trim());
    if (!editAmountInput.trim() || !Number.isInteger(nextAmount) || nextAmount <= 0) {
      setEditError('Enter a valid payment amount in whole Ringgit (e.g. 200).');
      return;
    }
    if (nextAmount > MAX_PAYMENT_AMOUNT) {
      setEditError(`Payment amount cannot exceed RM ${MAX_PAYMENT_AMOUNT.toLocaleString()}.`);
      return;
    }

    const projectedTotalPaid = Math.max(0, currentRecipient.total_paid - editingPayment.amount + nextAmount);
    if (
      projectedTotalPaid > currentRecipient.loan_amount &&
      projectedTotalPaid > currentRecipient.total_paid &&
      !window.confirm(
        `Updating this payment to RM ${nextAmount.toLocaleString()} will bring total paid (RM ${projectedTotalPaid.toLocaleString()}) above the loan amount (RM ${currentRecipient.loan_amount.toLocaleString()}). Save anyway?`,
      )
    ) {
      return;
    }

    try {
      setSavingEdit(true);
      const result = await updateLoanPayment({
        paymentId: editingPayment.id,
        paymentDate: editPaymentDate,
        amount: nextAmount,
      });
      applyMutationTotals(result);
      setEditingPayment(null);
      setEditPaymentDate('');
      setEditAmountInput('');
      setEditError(null);
      await loadPayments();
    } catch (err: unknown) {
      // Keep dialog open on error so edited inputs are preserved
      setEditError(err instanceof Error ? err.message : 'Failed to update payment.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeletePayment = async () => {
    const payment = pendingDeletePayment;
    if (!payment) return;
    if (deleteConfirmText.trim() !== 'DELETE') {
      alert('Please type DELETE to confirm.');
      return;
    }

    try {
      setDeletingPaymentId(payment.id);
      const result = await deleteLoanPayment(payment.id);

      // Remove Storage receipt AFTER the DB transaction commits (best-effort)
      if (result.receipt_path && isSupabaseConfigured() && supabase) {
        await supabase.storage.from(STUDY_LOAN_BUCKET).remove([result.receipt_path]).catch(() => {});
      }

      setPendingDeletePayment(null);
      setDeleteConfirmText('');
      applyMutationTotals(result);
      await loadPayments();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'Failed to delete payment.');
    } finally {
      setDeletingPaymentId(null);
    }
  };

  const totalLoaned = currentRecipient.loan_amount;
  const totalPaid = currentRecipient.total_paid;
  const remaining = Math.max(0, totalLoaned - totalPaid);
  const progressPct = totalLoaned > 0 ? (totalPaid / totalLoaned) * 100 : 0;

  const yearlyTotals = useMemo(() => {
    const map: Record<string, number> = {};
    for (const p of payments) {
      const raw = p.payment_date || p.paid_at?.slice(0, 10);
      if (!raw) continue;
      const y = raw.slice(0, 4);
      map[y] = (map[y] || 0) + p.amount;
    }
    return Object.entries(map).sort(([a], [b]) => b.localeCompare(a));
  }, [payments]);

  const undatedCount = useMemo(() => payments.filter((p) => !p.payment_date).length, [payments]);

  const titleName = [recipient.full_name_en, recipient.full_name_zh?.trim()].filter(Boolean).join(' · ');

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="bg-white border-b sticky top-0 z-10">
        <div className="max-w-4xl mx-auto px-4 py-4 flex items-center gap-3">
          <Button variant="ghost" onClick={onBack}>
            <ArrowLeft className="w-4 h-4 mr-1" />
            Back
          </Button>
          <div>
            <h1 className="font-semibold text-lg">Loan repayments · {titleName}</h1>
            <p className="text-xs text-gray-500">
              {recipient.university} · {recipient.association}
            </p>
          </div>
        </div>
      </div>

      <div className="max-w-4xl mx-auto px-4 py-6 space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Summary</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
              <div className="border rounded-lg p-3 bg-blue-50">
                <p className="text-xs text-gray-500">Total loan</p>
                <p className="text-lg font-semibold text-blue-700 tabular-nums">RM {totalLoaned.toLocaleString()}</p>
              </div>
              <div className="border rounded-lg p-3 bg-green-50">
                <p className="text-xs text-gray-500">Total paid</p>
                <p className="text-lg font-semibold text-green-700 tabular-nums">RM {totalPaid.toLocaleString()}</p>
              </div>
              <div className="border rounded-lg p-3 bg-amber-50">
                <p className="text-xs text-gray-500">Remaining</p>
                <p className="text-lg font-semibold text-amber-700 tabular-nums">RM {remaining.toLocaleString()}</p>
              </div>
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-gray-600">
                <span>Overall progress</span>
                <span>{Math.round(Math.min(100, progressPct))}%</span>
              </div>
              <div className="h-2 bg-gray-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-green-600 rounded-full"
                  style={{ width: `${Math.min(100, progressPct)}%` }}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Add payment</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-gray-600">
              Enter when the student paid, the amount, and optionally upload a receipt. Dated payments are automatically
              included in the Monthly Summary under Loan portfolio analytics.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-2">
                <Label htmlFor="new-payment-date">Payment date *</Label>
                <Input
                  id="new-payment-date"
                  type="date"
                  min={MIN_PAYMENT_DATE}
                  max={todayLocalISO()}
                  value={paymentDate}
                  onChange={(e) => {
                    pendingIdempotencyKeyRef.current = null;
                    setPaymentDate(e.target.value);
                  }}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="new-payment-amount">Amount (RM) *</Label>
                <Input
                  id="new-payment-amount"
                  type="number"
                  min="1"
                  step="1"
                  value={amountInput}
                  onChange={(e) => {
                    pendingIdempotencyKeyRef.current = null;
                    setAmountInput(e.target.value);
                  }}
                  placeholder="e.g. 200"
                />
              </div>
              <div className="space-y-2">
                <Label>Receipt / proof (optional)</Label>
                <div className="border-2 border-dashed border-gray-300 rounded-lg px-3 py-2 text-center">
                  <input
                    type="file"
                    accept=".pdf,.png,.jpg,.jpeg,.webp"
                    id="new-payment-receipt"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0] || null;
                      if (file) {
                        const fileError = validateUploadFile(file, 'Receipt');
                        if (fileError) {
                          alert(fileError);
                          e.target.value = '';
                          setReceiptFile(null);
                          return;
                        }
                      }
                      setReceiptFile(file);
                    }}
                  />
                  <label htmlFor="new-payment-receipt" className="cursor-pointer text-xs text-gray-600">
                    {receiptFile ? receiptFile.name : 'Upload (optional)'}
                  </label>
                </div>
              </div>
            </div>
            <div className="flex justify-end">
              <Button type="button" onClick={handleSavePayment} disabled={saving}>
                {saving ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    Saving...
                  </>
                ) : (
                  'Save payment'
                )}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Payment history</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {undatedCount > 0 && (
              <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                <span>
                  {undatedCount} payment {undatedCount === 1 ? 'record is' : 'records are'} missing a payment date and
                  won&apos;t appear in Monthly Summary stats. Click <strong>Edit</strong> to backfill the date.
                </span>
              </div>
            )}

            {loading ? (
              <div className="flex items-center justify-center py-8 text-gray-500 text-sm">
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Loading payments...
              </div>
            ) : loadError ? (
              <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 space-y-2">
                <p>Could not load payment history: {loadError}</p>
                <Button type="button" size="sm" variant="outline" onClick={loadPayments}>
                  Retry
                </Button>
              </div>
            ) : payments.length === 0 ? (
              <p className="text-gray-500 text-sm">No payments recorded yet.</p>
            ) : (
              <ul className="space-y-2">
                {payments.map((p) => {
                  const isOpeningBalance = isOpeningBalanceNote(p.notes);
                  return (
                    <li
                      key={p.id}
                      className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border rounded-lg px-3 py-3 text-sm"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium tabular-nums">RM {p.amount.toLocaleString()}</span>
                          {p.payment_date ? (
                            <span className="text-gray-600 tabular-nums">· Paid on {p.payment_date}</span>
                          ) : (
                            <span className="text-gray-500">· Recorded {formatRecordedDate(p.paid_at)}</span>
                          )}
                          {isOpeningBalance && (
                            <Badge
                              variant="outline"
                              className="text-[11px] font-normal bg-slate-100 text-slate-700 border-slate-300"
                            >
                              Opening balance
                            </Badge>
                          )}
                        </div>
                        {!p.payment_date && (
                          <div>
                            <Badge
                              variant="outline"
                              className="text-[11px] font-normal bg-amber-50 text-amber-900 border-amber-300 gap-1"
                            >
                              <AlertTriangle className="w-3 h-3" />
                              No payment date — excluded from monthly stats
                            </Badge>
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {p.receipt_path && (
                          <Button type="button" size="sm" variant="outline" onClick={() => openReceipt(p.receipt_path)}>
                            <ExternalLink className="w-3 h-3 mr-1" />
                            View receipt
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => openEditPaymentDialog(p)}
                        >
                          <Pencil className="w-3 h-3 mr-1" />
                          Edit
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="text-red-700 border-red-200 hover:bg-red-50"
                          onClick={() => {
                            setPendingDeletePayment(p);
                            setDeleteConfirmText('');
                          }}
                        >
                          <Trash2 className="w-3 h-3 mr-1" />
                          Delete
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        {yearlyTotals.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Yearly summary</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {yearlyTotals.map(([year, total]) => (
                <div key={year} className="flex items-center justify-between border-b last:border-b-0 pb-2">
                  <span>{year}</span>
                  <span className="font-semibold tabular-nums">RM {total.toLocaleString()}</span>
                </div>
              ))}
            </CardContent>
          </Card>
        )}
      </div>

      {/* Edit payment dialog */}
      <Dialog
        open={!!editingPayment}
        onOpenChange={(open) => {
          if (!open) closeEditPaymentDialog();
        }}
      >
        <DialogContent className="bg-white text-black border-gray-300">
          <DialogHeader>
            <DialogTitle className="text-black">Edit payment record</DialogTitle>
            <DialogDescription className="text-gray-700">
              Update the payment date or amount. Any attached receipt is preserved, and the student&apos;s totals will
              recalculate automatically.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-1">
            {editError && (
              <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                {editError}
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="edit-payment-date" className="text-black">
                Payment date *
              </Label>
              <Input
                id="edit-payment-date"
                type="date"
                min={MIN_PAYMENT_DATE}
                max={todayLocalISO()}
                value={editPaymentDate}
                onChange={(e) => setEditPaymentDate(e.target.value)}
                className="bg-white text-black border-gray-400"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-payment-amount" className="text-black">
                Amount (RM) *
              </Label>
              <Input
                id="edit-payment-amount"
                type="number"
                min="1"
                step="1"
                value={editAmountInput}
                onChange={(e) => setEditAmountInput(e.target.value)}
                className="bg-white text-black border-gray-400"
              />
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeEditPaymentDialog} disabled={savingEdit}>
              Cancel
            </Button>
            <Button type="button" onClick={handleSaveEditedPayment} disabled={savingEdit}>
              {savingEdit ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Saving...
                </>
              ) : (
                'Save changes'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete payment confirmation dialog */}
      <Dialog
        open={!!pendingDeletePayment}
        onOpenChange={(open) => {
          if (!open) {
            setPendingDeletePayment(null);
            setDeleteConfirmText('');
          }
        }}
      >
        <DialogContent className="bg-white text-black border-gray-300">
          <DialogHeader>
            <DialogTitle className="text-black">Delete payment record?</DialogTitle>
            <DialogDescription className="text-black">
              This will remove the payment and recalculate the student&apos;s paid and remaining balance.
              Type <strong>DELETE</strong> to confirm.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="delete-confirm-payment" className="text-black">Confirmation text</Label>
            <Input
              id="delete-confirm-payment"
              className="bg-white text-black border-gray-400 placeholder:text-gray-600"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder="Type DELETE"
              autoComplete="off"
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setPendingDeletePayment(null);
                setDeleteConfirmText('');
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="outline"
              className="border-red-600 bg-red-600 text-white hover:bg-red-700 hover:text-white disabled:opacity-100 disabled:bg-red-200 disabled:text-red-700 disabled:border-red-300"
              disabled={deleteConfirmText.trim() !== 'DELETE' || !!deletingPaymentId}
              onClick={handleDeletePayment}
            >
              {deletingPaymentId ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Deleting...
                </>
              ) : (
                'Delete payment'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
