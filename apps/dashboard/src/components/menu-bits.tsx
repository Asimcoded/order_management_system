'use client';

import { DIET_LABELS, paiseToRupeesString, rupeesToPaise, type DietType } from '@brewops/shared';
import { cn } from '@brewops/ui';

const DIET_COLOURS: Record<DietType, string> = {
  VEG: 'border-green-700 bg-green-700',
  EGG: 'border-amber-800 bg-amber-800',
  NON_VEG: 'border-red-700 bg-red-700',
};

/** FSSAI veg / egg / non-veg mark: a dot in a square. */
export function DietMark({ type, className }: { type: DietType; className?: string }) {
  const colour = DIET_COLOURS[type];
  return (
    <span
      role="img"
      aria-label={DIET_LABELS[type]}
      title={DIET_LABELS[type]}
      className={cn(
        'inline-flex size-4 shrink-0 items-center justify-center rounded-sm border-2 bg-card',
        colour.split(' ')[0],
        className,
      )}
    >
      <span className={cn('size-1.5 rounded-full', colour.split(' ')[1])} />
    </span>
  );
}

/** On/off switch (role="switch"), large enough to tap on a tablet. */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
        checked ? 'bg-success' : 'bg-muted-foreground/40',
      )}
    >
      <span
        className={cn(
          'inline-block size-5 rounded-full bg-white shadow transition-transform',
          checked ? 'translate-x-6' : 'translate-x-1',
        )}
      />
    </button>
  );
}

/** 15000 → "150", 15050 → "150.50", null → "" (for rupee inputs) */
export function rupeesText(paise: number | null | undefined): string {
  if (paise === null || paise === undefined) return '';
  return paiseToRupeesString(paise).replace(/\.00$/, '');
}

/** "150.5" → 15050; "" → null; anything else → undefined (invalid) */
export function parseRupees(text: string): number | null | undefined {
  if (!text.trim()) return null;
  try {
    return rupeesToPaise(text);
  } catch {
    return undefined;
  }
}
