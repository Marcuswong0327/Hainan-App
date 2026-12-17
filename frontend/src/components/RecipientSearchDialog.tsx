import { useMemo } from 'react';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Input } from '../ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { Building2, DollarSign, Eye, GraduationCap, Phone, Search, X } from 'lucide-react';
import type { LoanRecipient } from '../types/studyLoan';
import { searchLoanRecipients } from '../lib/searchRecipients';

const MAX_DISPLAY_RESULTS = 50;

interface RecipientSearchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  recipients: LoanRecipient[];
  query: string;
  onQueryChange: (value: string) => void;
  onSelectViewEdit: (recipient: LoanRecipient) => void;
  onSelectPayments: (recipient: LoanRecipient) => void;
}

export function RecipientSearchDialog({
  open,
  onOpenChange,
  recipients,
  query,
  onQueryChange,
  onSelectViewEdit,
  onSelectPayments,
}: RecipientSearchDialogProps) {
  const { matches, totalCount } = useMemo(
    () => searchLoanRecipients(recipients, query, MAX_DISPLAY_RESULTS),
    [recipients, query],
  );

  const trimmedQuery = query.trim();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-white text-slate-900 border-slate-200 sm:max-w-2xl max-h-[85vh] flex flex-col overflow-hidden p-0 gap-0">
        <DialogHeader className="px-6 pt-6 pb-4 border-b border-slate-100 shrink-0">
          <DialogTitle className="text-slate-900 flex items-center gap-2">
            <Search className="w-5 h-5 text-indigo-600" />
            Search Loan Recipients
          </DialogTitle>
          <DialogDescription className="text-slate-600">
            Search by English/Chinese name, phone number, association name, or university name. Click a student to view
            details or jump to payments.
          </DialogDescription>
        </DialogHeader>

        <div className="px-6 py-4 border-b border-slate-100 bg-slate-50/70 space-y-2 shrink-0">
          <div className="relative flex items-center">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
            <Input
              autoFocus
              aria-label="Search loan recipients"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="Type name, phone (e.g. 0123456789), association, or university..."
              className="pl-9 pr-16 bg-white text-slate-900 border-slate-300"
            />
            {query && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onQueryChange('')}
                className="absolute right-1 h-7 px-2 text-xs text-slate-500 hover:text-slate-800"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5 mr-1" />
                Clear
              </Button>
            )}
          </div>
          <p className="text-xs text-slate-500">
            {trimmedQuery ? (
              totalCount > matches.length ? (
                <>
                  Showing <strong>{matches.length}</strong> of <strong>{totalCount}</strong> matches — type more to
                  narrow results.
                </>
              ) : (
                <>
                  Found <strong>{totalCount}</strong> matching student{totalCount === 1 ? '' : 's'}.
                </>
              )
            ) : (
              <>
                Showing {matches.length} of {totalCount} student{totalCount === 1 ? '' : 's'} alphabetically. Start
                typing to filter.
              </>
            )}
          </p>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-2.5 max-h-[60vh]">
          {matches.length === 0 ? (
            <div className="py-12 text-center space-y-3">
              <p className="text-sm font-medium text-slate-700">
                {trimmedQuery ? `No recipients match "${trimmedQuery}".` : 'No loan recipients on file yet.'}
              </p>
              <p className="text-xs text-slate-500">
                Try another English/Chinese name, phone number, association, or university.
              </p>
              {trimmedQuery && (
                <Button type="button" variant="outline" size="sm" onClick={() => onQueryChange('')}>
                  Clear search
                </Button>
              )}
            </div>
          ) : (
            matches.map(({ recipient: r, matchedFields }) => {
              const remaining = Math.max(0, r.loan_amount - r.total_paid);
              return (
                <div
                  key={r.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    onOpenChange(false);
                    onSelectViewEdit(r);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpenChange(false);
                      onSelectViewEdit(r);
                    }
                  }}
                  className="rounded-lg border border-slate-200 bg-white p-3.5 hover:border-indigo-300 hover:bg-indigo-50/30 transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-slate-900">{r.full_name_en}</span>
                        {r.full_name_zh?.trim() && (
                          <span className="text-sm text-slate-600">· {r.full_name_zh.trim()}</span>
                        )}
                        <Badge
                          variant={r.status === 'completed' ? 'default' : 'secondary'}
                          className={
                            r.status === 'completed'
                              ? 'bg-green-600 text-white text-[11px]'
                              : 'bg-amber-600 text-white text-[11px]'
                          }
                        >
                          {r.status}
                        </Badge>
                        {matchedFields.map((field) => (
                          <Badge
                            key={field}
                            variant="outline"
                            className="text-[10px] font-medium bg-indigo-50 text-indigo-800 border-indigo-200"
                          >
                            Matched: {field}
                          </Badge>
                        ))}
                      </div>

                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                        <span className="inline-flex items-center gap-1">
                          <Phone className="w-3.5 h-3.5 text-slate-400" />
                          {r.phone_number || '—'}
                        </span>
                        <span className="inline-flex items-center gap-1 max-w-full truncate">
                          <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="truncate">{r.association || '—'}</span>
                        </span>
                        <span className="inline-flex items-center gap-1 max-w-full truncate">
                          <GraduationCap className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span className="truncate">{r.university || '—'}</span>
                        </span>
                      </div>

                      <div className="text-xs text-slate-600 tabular-nums">
                        Paid <strong className="text-emerald-800">RM {r.total_paid.toLocaleString()}</strong> / RM{' '}
                        {r.loan_amount.toLocaleString()}{' '}
                        <span className="text-amber-800">(Left RM {remaining.toLocaleString()})</span>
                      </div>
                    </div>

                    <div className="flex sm:flex-col gap-1.5 shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="bg-white h-8 text-xs"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenChange(false);
                          onSelectViewEdit(r);
                        }}
                      >
                        <Eye className="w-3.5 h-3.5 mr-1" />
                        View / Edit
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="bg-white h-8 text-xs"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenChange(false);
                          onSelectPayments(r);
                        }}
                      >
                        <DollarSign className="w-3.5 h-3.5 mr-1" />
                        {r.status === 'active' && remaining > 0 ? 'Record payment' : 'Payments'}
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
