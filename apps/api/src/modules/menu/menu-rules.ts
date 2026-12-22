import { ForbiddenException } from '@nestjs/common';
import {
  PERMISSIONS,
  describeSchedule,
  isWithinSchedule,
  type MenuImageDto,
  type MenuSchedule,
  type PermissionKey,
} from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';

export interface ScheduleRow {
  availableDays: string[];
  availableFrom: string | null;
  availableTo: string | null;
}

export const scheduleOf = (row: ScheduleRow): MenuSchedule => ({
  availableDays: row.availableDays,
  availableFrom: row.availableFrom,
  availableTo: row.availableTo,
});

export const isOpenNow = (row: ScheduleRow, at: Date) => isWithinSchedule(scheduleOf(row), at);
export const scheduleText = (row: ScheduleRow) => describeSchedule(scheduleOf(row));

interface OverrideRow {
  outletId: string;
  pricePaise: number | null;
  isAvailable: boolean | null;
  ignoreStock: boolean;
}

/** The outlet's own price if it has one, else the menu price. */
export function outletPrice(
  item: { pricePaise: number; overrides: OverrideRow[] },
  outletId: string,
) {
  return item.overrides.find((o) => o.outletId === outletId)?.pricePaise ?? item.pricePaise;
}

/** An outlet's own sold-out switch wins; otherwise the item's switch for every outlet applies. */
export function isSoldOut(
  item: { isAvailable: boolean; overrides: OverrideRow[] },
  outletId: string,
) {
  const own = item.overrides.find((o) => o.outletId === outletId)?.isAvailable;
  return !(own ?? item.isAvailable);
}

/** A manager sells it here although stock says it can't be made (TC-STK-08). */
export function ignoresStock(item: { overrides: OverrideRow[] }, outletId: string) {
  return item.overrides.find((o) => o.outletId === outletId)?.ignoreStock ?? false;
}

/** Public URLs of an item's two image sizes. */
export function imageUrls(key: string | null, publicBase: string | undefined): MenuImageDto | null {
  if (!key) return null;
  const base = (publicBase ?? '/api/v1/media').replace(/\/+$/, '');
  return { thumb: `${base}/${key}-thumb.webp`, large: `${base}/${key}-large.webp` };
}

/** Throws 403 unless the caller holds `key` (for rules finer than the route's own permission). */
export function requirePermission(key: PermissionKey, action: string): void {
  if (!requestContext.require().permissions?.has(key)) {
    throw new ForbiddenException(`${action} needs “${PERMISSIONS[key].label}”`);
  }
}
