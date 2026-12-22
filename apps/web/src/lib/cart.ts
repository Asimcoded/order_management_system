import { MAX_LINE_QUANTITY, type PublicMenuDto, type PublicMenuItemDto } from '@brewops/shared';
import { useCallback, useMemo, useSyncExternalStore } from 'react';

/** Only what was chosen. Names and prices always come from the live menu. */
export interface CartLine {
  menuItemId: string;
  variantId: string | null;
  modifierIds: string[];
  quantity: number;
  notes: string;
  /** Shown if the item has left the menu */
  name: string;
}

export interface ShownLine extends CartLine {
  index: number;
  modifierNames: string[];
  unitPricePaise: number;
  /** Why it can't be ordered now */
  problem: string | null;
}

const EMPTY: CartLine[] = [];
const listeners = new Set<() => void>();
/** Parsed carts, so React sees the same array until something changes */
const parsed = new Map<string, { raw: string; lines: CartLine[] }>();

/** One cart per outlet, and a separate one per table */
export const cartKey = (outlet: string, table?: string | null) =>
  `brewops:cart:${outlet}${table ? `:${table}` : ''}`;

function read(key: string): CartLine[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    // Private mode without storage: the cart lives in `parsed` only
    return parsed.get(key)?.lines ?? EMPTY;
  }
  if (!raw) return EMPTY;
  const known = parsed.get(key);
  if (known?.raw === raw) return known.lines;
  try {
    const lines = JSON.parse(raw) as CartLine[];
    parsed.set(key, { raw, lines });
    return lines;
  } catch {
    return EMPTY;
  }
}

export function writeCart(key: string, lines: CartLine[]): void {
  const raw = JSON.stringify(lines);
  parsed.set(key, { raw, lines });
  try {
    if (lines.length) localStorage.setItem(key, raw);
    else localStorage.removeItem(key);
  } catch {
    // see read()
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

const sameChoice = (a: CartLine, b: CartLine) =>
  a.menuItemId === b.menuItemId &&
  a.variantId === b.variantId &&
  a.notes === b.notes &&
  [...a.modifierIds].sort().join() === [...b.modifierIds].sort().join();

export function useCart(key: string, menu: PublicMenuDto | undefined) {
  const lines = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => EMPTY,
  );
  const items = useMemo(
    () => new Map(menu?.categories.flatMap((c) => c.items).map((i) => [i.id, i])),
    [menu],
  );
  const shown = useMemo(
    () => lines.map((line, index) => show(line, index, items.get(line.menuItemId))),
    [lines, items],
  );
  const add = useCallback(
    (line: CartLine) => {
      const current = read(key);
      const same = current.find((l) => sameChoice(l, line));
      writeCart(
        key,
        same
          ? current.map((l) =>
              l === same
                ? { ...l, quantity: Math.min(MAX_LINE_QUANTITY, l.quantity + line.quantity) }
                : l,
            )
          : [...current, line],
      );
    },
    [key],
  );
  /** 0 removes the line */
  const setQuantity = useCallback(
    (index: number, quantity: number) =>
      writeCart(
        key,
        read(key).flatMap((l, i) =>
          i !== index
            ? [l]
            : quantity > 0
              ? [{ ...l, quantity: Math.min(MAX_LINE_QUANTITY, quantity) }]
              : [],
        ),
      ),
    [key],
  );
  const clear = useCallback(() => writeCart(key, []), [key]);
  return {
    lines: shown,
    count: shown.reduce((sum, l) => sum + l.quantity, 0),
    subtotalPaise: shown.reduce((sum, l) => sum + l.quantity * l.unitPricePaise, 0),
    blocked: shown.some((l) => l.problem),
    add,
    setQuantity,
    clear,
  };
}

function show(line: CartLine, index: number, item: PublicMenuItemDto | undefined): ShownLine {
  const variant = item?.variants.find((v) => v.id === line.variantId);
  const all = item?.modifierGroups.flatMap((g) => g.modifiers) ?? [];
  const modifiers = all.filter((m) => line.modifierIds.includes(m.id));
  const missing =
    !item || (item.variants.length > 0 && !variant) || modifiers.length !== line.modifierIds.length;
  const problem = missing
    ? 'No longer on the menu'
    : item.soldOut || variant?.isAvailable === false || modifiers.some((m) => !m.isAvailable)
      ? 'Sold out'
      : !item.availableNow
        ? 'Not served right now'
        : null;
  return {
    ...line,
    index,
    name: item ? (variant ? `${item.name} (${variant.name})` : item.name) : line.name,
    modifierNames: modifiers.map((m) => m.name),
    unitPricePaise: item
      ? (variant?.pricePaise ?? item.pricePaise) + modifiers.reduce((s, m) => s + m.pricePaise, 0)
      : 0,
    problem,
  };
}
