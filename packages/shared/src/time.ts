/**
 * All timestamps are stored in UTC. Business rules (business day, financial year,
 * invoice series) are evaluated in India Standard Time, which has no daylight saving.
 */
export const IST_TIMEZONE = 'Asia/Kolkata';
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export interface IstDateParts {
  year: number;
  /** 1–12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** 0 = Sunday … 6 = Saturday */
  dayOfWeek: number;
}

export function toIstParts(date: Date): IstDateParts {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return {
    year: ist.getUTCFullYear(),
    month: ist.getUTCMonth() + 1,
    day: ist.getUTCDate(),
    hour: ist.getUTCHours(),
    minute: ist.getUTCMinutes(),
    dayOfWeek: ist.getUTCDay(),
  };
}

/** Year in which the Indian financial year (1 April – 31 March, IST) containing `date` starts. */
export function financialYearStart(date: Date): number {
  const { year, month } = toIstParts(date);
  return month >= 4 ? year : year - 1;
}

/**
 * Financial-year label used in invoice series.
 * - style "dash":    "26-27"  (default, e.g. MG1/26-27/000123)
 * - style "compact": "2627"   (offline device series, e.g. MG1T1/2627/00012)
 */
export function financialYearLabel(date: Date, style: 'dash' | 'compact' = 'dash'): string {
  const start = financialYearStart(date);
  const a = String(start % 100).padStart(2, '0');
  const b = String((start + 1) % 100).padStart(2, '0');
  return style === 'dash' ? `${a}-${b}` : `${a}${b}`;
}

/** UTC instants for the start (inclusive) and end (exclusive) of the IST calendar day containing `date`. */
export function istDayBounds(date: Date): { start: Date; end: Date } {
  const { year, month, day } = toIstParts(date);
  const start = new Date(Date.UTC(year, month - 1, day) - IST_OFFSET_MS);
  return { start, end: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
}

const istFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: IST_TIMEZONE,
  dateStyle: 'medium',
  timeStyle: 'short',
});

/** Human-readable IST date-time, e.g. "14 Dec 2026, 10:42 am". */
export function formatIst(date: Date): string {
  return istFormatter.format(date);
}
