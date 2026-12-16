/**
 * PII redaction for everything written to disk (captures, report attachments): e-mail addresses,
 * payment card numbers (Luhn-checked) and phone numbers (9–15 digits). It is tuned not to touch
 * what travel answers are full of: prices, weights, sizes, dates, times, flight numbers and
 * booking codes.
 */

const EMAIL = /[\w.%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// 13–19 digits, optionally grouped with single spaces or dashes.
const CARD = /(?<![\w$.,:/])\d(?:[ -]?\d){12,18}(?![\w.,:/])/g;
// A run of digits and phone punctuation, optionally starting with + or (. Not after $ (prices),
// : or / (times, URLs) and not followed by : (a date before a time).
const PHONE = /(?<![\w$@.,:/])(?:\+|\()?\d[\d ().-]{6,}\d(?![\w@:/])/g;

function digitsOf(text: string): string {
  return text.replace(/\D/g, '');
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

export function redactPii(text: string): string {
  return text
    .replace(EMAIL, '[REDACTED_EMAIL]')
    .replace(CARD, (match) => (passesLuhn(digitsOf(match)) ? '[REDACTED_CARD]' : match))
    .replace(PHONE, (match) => {
      const count = digitsOf(match).length;
      return count >= 9 && count <= 15 ? '[REDACTED_PHONE]' : match;
    });
}

/** Redacts every string inside a JSON-like value (object keys are left alone). */
export function redactDeep<T>(value: T): T {
  const visit = (item: unknown): unknown => {
    if (typeof item === 'string') return redactPii(item);
    if (Array.isArray(item)) return item.map(visit);
    if (typeof item === 'object' && item !== null) {
      return Object.fromEntries(Object.entries(item).map(([key, child]) => [key, visit(child)]));
    }
    return item;
  };
  return visit(value) as T;
}
