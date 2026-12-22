'use client';

import { MAX_LINE_QUANTITY, formatINR, type PublicMenuItemDto } from '@brewops/shared';
import { Button, Field, Input } from '@brewops/ui';
import { Dialog } from '@brewops/ui/dialog';
import { useState } from 'react';
import type { CartLine } from '../lib/cart';
import { DietMark, Stepper } from './bits';

/** Size, add-ons, a note and how many. `onAdd` is missing when ordering isn't possible now. */
export function ItemDialog({
  item,
  onClose,
  onAdd,
}: {
  item: PublicMenuItemDto;
  onClose: () => void;
  onAdd?: (line: CartLine) => void;
}) {
  const [variantId, setVariantId] = useState(
    () => item.variants.find((v) => v.isAvailable)?.id ?? null,
  );
  const [modifierIds, setModifierIds] = useState<string[]>([]);
  const [quantity, setQuantity] = useState(1);
  const [notes, setNotes] = useState('');

  const base = item.variants.find((v) => v.id === variantId)?.pricePaise ?? item.pricePaise;
  const extras = item.modifierGroups
    .flatMap((g) => g.modifiers)
    .filter((m) => modifierIds.includes(m.id))
    .reduce((sum, m) => sum + m.pricePaise, 0);
  const chosen = (group: PublicMenuItemDto['modifierGroups'][number]) =>
    group.modifiers.filter((m) => modifierIds.includes(m.id)).length;
  const missing = item.modifierGroups.find((g) => chosen(g) < g.minSelect);

  return (
    <Dialog
      open
      onClose={onClose}
      title={item.name}
      footer={
        onAdd && (
          <div className="flex w-full items-center gap-3">
            <Stepper
              label={item.name}
              value={quantity}
              min={1}
              max={MAX_LINE_QUANTITY}
              onChange={setQuantity}
            />
            <Button
              className="flex-1"
              disabled={!!missing}
              onClick={() => {
                onAdd({
                  menuItemId: item.id,
                  variantId,
                  modifierIds,
                  quantity,
                  notes: notes.trim(),
                  name: item.name,
                });
                onClose();
              }}
            >
              {missing
                ? `Choose ${missing.name}`
                : `Add · ${formatINR((base + extras) * quantity)}`}
            </Button>
          </div>
        )
      }
    >
      <div className="flex flex-col gap-5">
        {item.image && (
          // eslint-disable-next-line @next/next/no-img-element -- already resized on upload
          <img
            src={item.image.large}
            alt=""
            className="aspect-[4/3] w-full rounded-xl object-cover"
          />
        )}
        <div className="flex flex-col gap-2 text-sm">
          <DietMark diet={item.dietType} withText />
          {item.description && <p className="text-muted-foreground">{item.description}</p>}
          {item.allergens.length > 0 && <p>Contains {item.allergens.join(', ')}</p>}
        </div>

        {item.variants.length > 0 && (
          <fieldset className="flex flex-col">
            <legend className="pb-1 font-medium">Size</legend>
            {item.variants.map((v) => (
              <Choice
                key={v.id}
                type="radio"
                name="variant"
                label={v.name}
                price={formatINR(v.pricePaise)}
                checked={v.id === variantId}
                soldOut={!v.isAvailable}
                onChange={() => setVariantId(v.id)}
              />
            ))}
          </fieldset>
        )}

        {item.modifierGroups.map((group) => {
          const single = group.maxSelect === 1 && group.minSelect === 1;
          const full = chosen(group) >= group.maxSelect;
          return (
            <fieldset key={group.id} className="flex flex-col">
              <legend className="pb-1 font-medium">
                {group.name}{' '}
                <span className="text-sm font-normal text-muted-foreground">
                  {rule(group.minSelect, group.maxSelect)}
                </span>
              </legend>
              {group.modifiers.map((m) => {
                const checked = modifierIds.includes(m.id);
                return (
                  <Choice
                    key={m.id}
                    type={single ? 'radio' : 'checkbox'}
                    name={group.id}
                    label={m.name}
                    price={m.pricePaise ? `+${formatINR(m.pricePaise)}` : ''}
                    checked={checked}
                    soldOut={!m.isAvailable}
                    disabled={!single && !checked && full}
                    onChange={() =>
                      setModifierIds((ids) => {
                        if (checked && !single) return ids.filter((id) => id !== m.id);
                        const others = single
                          ? ids.filter((id) => !group.modifiers.some((x) => x.id === id))
                          : ids;
                        return [...others, m.id];
                      })
                    }
                  />
                );
              })}
            </fieldset>
          );
        })}

        {onAdd && (
          <Field label="Note for the kitchen (optional)" htmlFor="item-note">
            <Input
              id="item-note"
              maxLength={200}
              placeholder="Less sugar"
              className="text-base"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </Field>
        )}
      </div>
    </Dialog>
  );
}

function rule(min: number, max: number): string {
  if (min === max) return `choose ${min}`;
  return min > 0 ? `choose ${min} to ${max}` : `optional, up to ${max}`;
}

function Choice({
  label,
  price,
  soldOut,
  disabled,
  ...input
}: {
  type: 'radio' | 'checkbox';
  name: string;
  label: string;
  price: string;
  checked: boolean;
  soldOut: boolean;
  disabled?: boolean;
  onChange: () => void;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 border-b border-border py-2 last:border-0 has-disabled:cursor-default has-disabled:opacity-50">
      <input {...input} disabled={soldOut || disabled} className="size-5 accent-[var(--primary)]" />
      <span className="flex-1">
        {label}
        {soldOut && ' (sold out)'}
      </span>
      <span className="text-sm tabular-nums">{price}</span>
    </label>
  );
}
