'use client';

import {
  UNIT_LABELS,
  UNITS,
  displayUnit,
  roundQuantity,
  unitFactor,
  unitsFor,
  type BaseUnit,
  type StockStatus,
  type Unit,
} from '@brewops/shared';
import { Badge, Button, Input, Select, cn } from '@brewops/ui';
import type { ReactNode } from 'react';

export interface PickableIngredient {
  id: string;
  name: string;
  unit: BaseUnit;
}

/** "0.2" → 0.2; empty, negative or not a number → null */
export function parseQuantity(text: string): number | null {
  const value = Number(text.trim().replace(',', '.'));
  return text.trim() && Number.isFinite(value) && value >= 0 ? value : null;
}

/** 1200 G → { quantity: "1.2", unit: "KG" }, for editing */
export function editable(quantity: number, base: BaseUnit): { quantity: string; unit: Unit } {
  const unit = displayUnit(quantity, base);
  return { quantity: String(roundQuantity(quantity / unitFactor(unit))), unit };
}

const STATUS: Record<
  StockStatus,
  { tone: 'success' | 'warning' | 'danger' | 'neutral'; label: string }
> = {
  OK: { tone: 'success', label: 'OK' },
  LOW: { tone: 'warning', label: 'Low' },
  OUT: { tone: 'danger', label: 'Out' },
  NOT_COUNTED: { tone: 'neutral', label: 'Not counted yet' },
};
export const StockBadge = ({ status }: { status: StockStatus }) => (
  <Badge tone={STATUS[status].tone}>{STATUS[status].label}</Badge>
);

/** A number with its unit, e.g. 1.2 kg */
export function QuantityInput({
  label,
  quantity,
  unit,
  base,
  onChange,
  disabled,
  className,
}: {
  label: string;
  quantity: string;
  unit: Unit;
  base: BaseUnit | undefined;
  onChange: (value: { quantity: string; unit: Unit }) => void;
  disabled?: boolean;
  className?: string;
}) {
  const units: readonly Unit[] = base ? unitsFor(base) : UNITS;
  return (
    <div className={cn('flex gap-1', className)}>
      <Input
        aria-label={label}
        inputMode="decimal"
        className="w-24 min-w-0 text-right"
        value={quantity}
        disabled={disabled}
        onChange={(e) => onChange({ quantity: e.target.value, unit })}
      />
      <Select
        aria-label={`${label} unit`}
        className="w-24"
        value={unit}
        disabled={disabled || units.length < 2}
        onChange={(e) => onChange({ quantity, unit: e.target.value as Unit })}
      >
        {units.map((u) => (
          <option key={u} value={u}>
            {UNIT_LABELS[u]}
          </option>
        ))}
      </Select>
    </div>
  );
}

export interface Line {
  ingredientId: string;
  quantity: string;
  unit: Unit;
}
export const emptyLine = (): Line => ({ ingredientId: '', quantity: '', unit: 'G' });

/** Rows of "ingredient + amount"; `extra` adds a column (price, "instead of"). */
export function LinesEditor<T extends Line>({
  lines,
  onChange,
  ingredients,
  blank,
  extra,
  hideQuantity,
  name = 'Ingredient',
  addLabel = 'Add ingredient',
}: {
  lines: T[];
  onChange: (lines: T[]) => void;
  ingredients: readonly PickableIngredient[];
  blank: () => T;
  extra?: (line: T, update: (change: Partial<T>) => void, index: number) => ReactNode;
  hideQuantity?: (line: T) => boolean;
  name?: string;
  addLabel?: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      {lines.map((line, i) => {
        const update = (change: Partial<T>) =>
          onChange(lines.map((l, j) => (j === i ? { ...l, ...change } : l)));
        const chosen = ingredients.find((x) => x.id === line.ingredientId);
        return (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <Select
              aria-label={`${name} ${i + 1}`}
              className="min-w-40 flex-1"
              value={line.ingredientId}
              onChange={(e) => {
                const next = ingredients.find((x) => x.id === e.target.value);
                update({
                  ingredientId: e.target.value,
                  ...(next && next.unit !== chosen?.unit
                    ? { unit: unitsFor(next.unit).at(-1)! }
                    : {}),
                } as Partial<T>);
              }}
            >
              <option value="">Choose…</option>
              {ingredients.map((x) => (
                <option
                  key={x.id}
                  value={x.id}
                  disabled={lines.some((l, j) => j !== i && l.ingredientId === x.id)}
                >
                  {x.name}
                </option>
              ))}
            </Select>
            {!hideQuantity?.(line) && (
              <QuantityInput
                label={`${name} ${i + 1} amount`}
                quantity={line.quantity}
                unit={line.unit}
                base={chosen?.unit}
                onChange={(value) => update(value as Partial<T>)}
              />
            )}
            {extra?.(line, update, i)}
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Remove ${name.toLowerCase()} ${i + 1}`}
              onClick={() => onChange(lines.filter((_, j) => j !== i))}
            >
              ✕
            </Button>
          </div>
        );
      })}
      <Button
        variant="outline"
        size="sm"
        className="self-start"
        onClick={() => onChange([...lines, blank()])}
      >
        {addLabel}
      </Button>
    </div>
  );
}

/** Lines ready to send, or what is wrong with them. Rows left blank are skipped. */
export function readLines<T extends Line>(
  lines: readonly T[],
  options: { allowZero?: boolean } = {},
): (Omit<T, 'quantity'> & { quantity: number })[] | string {
  const result = [];
  for (const line of lines) {
    if (!line.ingredientId && !line.quantity.trim()) continue;
    if (!line.ingredientId) return 'Choose an ingredient in every row';
    const quantity = parseQuantity(line.quantity);
    if (quantity === null || (quantity === 0 && !options.allowZero)) {
      return 'Enter an amount in every row';
    }
    result.push({ ...line, quantity });
  }
  return result;
}
