import { toIstParts } from '@brewops/shared';

/** The IST calendar date of an instant, as a DATE value */
export function businessDate(at: Date): Date {
  const { year, month, day } = toIstParts(at);
  return new Date(Date.UTC(year, month - 1, day));
}
