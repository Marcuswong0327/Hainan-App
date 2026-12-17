import type { LoanRecipient } from '../types/studyLoan';

export type RecipientMatchField = 'Name' | 'Phone' | 'Association' | 'University';

export interface RecipientSearchMatch {
  recipient: LoanRecipient;
  matchedFields: RecipientMatchField[];
  score: number;
}

export interface RecipientSearchResult {
  matches: RecipientSearchMatch[];
  totalCount: number;
}

function normalizeDigits(value: string): string {
  return value.replace(/\D/g, '');
}

/**
 * Pure search utility for Loan Recipients across:
 * - English & Chinese names
 * - Phone number (hyphen/space insensitive)
 * - Association name
 * - University name
 */
export function searchLoanRecipients(
  recipients: LoanRecipient[],
  rawQuery: string,
  limit = 50,
): RecipientSearchResult {
  const query = rawQuery.trim().toLowerCase();
  const cappedLimit = Math.max(1, limit);

  if (!query) {
    const sorted = [...recipients].sort((a, b) =>
      (a.full_name_en || '').localeCompare(b.full_name_en || '', undefined, { sensitivity: 'base' }),
    );
    return {
      matches: sorted.slice(0, cappedLimit).map((recipient) => ({
        recipient,
        matchedFields: [],
        score: 0,
      })),
      totalCount: sorted.length,
    };
  }

  const queryDigits = normalizeDigits(query);
  const allowDigitPhoneMatch = queryDigits.length >= 2;
  const scored: RecipientSearchMatch[] = [];

  for (const recipient of recipients) {
    const matchedFields: RecipientMatchField[] = [];
    let score = 0;

    const nameEn = (recipient.full_name_en || '').trim().toLowerCase();
    const nameZh = (recipient.full_name_zh || '').trim().toLowerCase();
    const phoneRaw = (recipient.phone_number || '').trim().toLowerCase();
    const phoneDigits = normalizeDigits(phoneRaw);
    const association = (recipient.association || '').trim().toLowerCase();
    const university = (recipient.university || '').trim().toLowerCase();

    if (nameEn.includes(query) || (nameZh && nameZh.includes(query))) {
      matchedFields.push('Name');
      if (nameEn.startsWith(query) || (nameZh && nameZh.startsWith(query))) {
        score += 100;
      } else {
        score += 70;
      }
    }

    if (phoneRaw.includes(query) || (allowDigitPhoneMatch && phoneDigits.includes(queryDigits))) {
      matchedFields.push('Phone');
      if (phoneRaw.startsWith(query) || (allowDigitPhoneMatch && phoneDigits.startsWith(queryDigits))) {
        score += 90;
      } else {
        score += 65;
      }
    }

    if (association.includes(query)) {
      matchedFields.push('Association');
      score += association.startsWith(query) ? 55 : 40;
    }

    if (university.includes(query)) {
      matchedFields.push('University');
      score += university.startsWith(query) ? 55 : 40;
    }

    if (matchedFields.length > 0) {
      scored.push({ recipient, matchedFields, score });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (a.recipient.full_name_en || '').localeCompare(b.recipient.full_name_en || '', undefined, {
        sensitivity: 'base',
      }),
  );

  return {
    matches: scored.slice(0, cappedLimit),
    totalCount: scored.length,
  };
}
