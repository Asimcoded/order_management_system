import type { PublicMenuItemDto } from '@brewops/shared';
import { cn } from '@brewops/ui';

const DIET = {
  VEG: ['Veg', 'border-green-700 text-green-700 dark:text-green-400'],
  EGG: ['Contains egg', 'border-amber-700 text-amber-700 dark:text-amber-400'],
  NON_VEG: ['Non-veg', 'border-red-800 text-red-800 dark:text-red-400'],
} as const;

/** The square mark every Indian menu carries (FSSAI) */
export function DietMark({
  diet,
  withText = false,
}: {
  diet: PublicMenuItemDto['dietType'];
  withText?: boolean;
}) {
  const [label, color] = DIET[diet];
  return (
    <span className={cn('inline-flex items-center gap-2 text-sm', color)}>
      <span
        role={withText ? undefined : 'img'}
        aria-label={withText ? undefined : label}
        className="grid size-4 shrink-0 place-items-center rounded-sm border-2 border-current"
      >
        <span className="size-1.5 rounded-full bg-current" />
      </span>
      {withText && label}
    </span>
  );
}

export function Stepper({
  label,
  value,
  min = 0,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min?: number;
  max: number;
  onChange: (value: number) => void;
}) {
  const button =
    'grid size-11 place-items-center text-xl disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-ring rounded-xl';
  return (
    <div className="flex shrink-0 items-center rounded-xl border border-border">
      <button
        type="button"
        className={button}
        aria-label={value === 1 && min === 0 ? `Remove ${label}` : `One less ${label}`}
        disabled={value <= min}
        onClick={() => onChange(value - 1)}
      >
        −
      </button>
      <span className="min-w-6 text-center tabular-nums" aria-live="polite">
        {value}
      </span>
      <button
        type="button"
        className={button}
        aria-label={`One more ${label}`}
        disabled={value >= max}
        onClick={() => onChange(value + 1)}
      >
        +
      </button>
    </div>
  );
}
