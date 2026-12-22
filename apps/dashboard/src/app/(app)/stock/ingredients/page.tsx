'use client';

import {
  UNIT_LABELS,
  formatINR,
  formatQuantity,
  toBaseQuantity,
  unitFactor,
  unitsFor,
  type BaseUnit,
  type IngredientDto,
  type Unit,
} from '@brewops/shared';
import { Alert, Button, Card, Field, Input, Select } from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Dialog } from '@/components/dialog';
import { PageHeader, Spinner } from '@/components/no-access';
import { QuantityInput, editable, parseQuantity } from '@/components/stock-bits';
import { api, del, errorMessage, patch, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useAction, useIngredients } from '@/lib/stock';

const BASE_LABELS: Record<BaseUnit, string> = {
  G: 'Weight (kg, g)',
  ML: 'Volume (l, ml)',
  PCS: 'Pieces',
};

/** What recipes are made of (TASKS P6-03). */
export default function IngredientsPage() {
  const { can } = useAuth();
  const ingredients = useIngredients();
  const archived = useQuery({
    queryKey: ['stock', 'ingredients', 'archived'],
    queryFn: () => api<IngredientDto[]>('/inventory/ingredients?archived=true'),
  });
  const [editing, setEditing] = useState<IngredientDto | 'new' | null>(null);
  const { error, run } = useAction();

  if (ingredients.isLoading) return <Spinner />;
  return (
    <>
      <PageHeader
        title="Ingredients"
        description="Everything you buy and use, shared by all outlets. Each outlet has its own stock."
        actions={
          can('inventory.create') && (
            <Button onClick={() => setEditing('new')}>New ingredient</Button>
          )
        }
      />
      {ingredients.error && <Alert>{errorMessage(ingredients.error)}</Alert>}
      {error && <Alert className="mb-4">{error}</Alert>}
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-border text-left text-muted-foreground">
            <tr>
              <th className="px-4 py-3 font-medium">Name</th>
              <th className="px-4 py-3 text-right font-medium">Average cost</th>
              <th className="px-4 py-3 text-right font-medium">Alert at</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {ingredients.data?.map((i) => {
              const big = unitsFor(i.unit)[0]!;
              return (
                <tr key={i.id}>
                  <td className="px-4 py-2 font-medium">{i.name}</td>
                  <td className="px-4 py-2 text-right whitespace-nowrap tabular-nums">
                    {i.costPaise
                      ? `${formatINR(Math.round(i.costPaise * unitFactor(big)))} / ${UNIT_LABELS[big]}`
                      : '—'}
                  </td>
                  <td className="px-4 py-2 text-right whitespace-nowrap tabular-nums">
                    {i.reorderLevel ? formatQuantity(i.reorderLevel, i.unit) : '—'}
                  </td>
                  <td className="px-4 py-2 text-right">
                    {can('inventory.update') && (
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Edit ${i.name}`}
                        onClick={() => setEditing(i)}
                      >
                        Edit
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!ingredients.data?.length && (
          <p className="p-4 text-sm text-muted-foreground">
            Start with what matters most: coffee beans, milk, cups. You can add the rest later.
          </p>
        )}
      </Card>
      {!!archived.data?.length && (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            Archived ingredients ({archived.data.length})
          </summary>
          <Card className="mt-2 divide-y divide-border">
            {archived.data.map((i) => (
              <div key={i.id} className="flex items-center justify-between p-3">
                {i.name}
                {can('inventory.update') && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void run(() => post(`/inventory/ingredients/${i.id}/restore`))}
                  >
                    Restore
                  </Button>
                )}
              </div>
            ))}
          </Card>
        </details>
      )}
      {editing && (
        <IngredientDialog
          ingredient={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

function IngredientDialog({
  ingredient,
  onClose,
}: {
  ingredient: IngredientDto | null;
  onClose: () => void;
}) {
  const [name, setName] = useState(ingredient?.name ?? '');
  const [base, setBase] = useState<BaseUnit>(ingredient?.unit ?? 'G');
  const [level, setLevel] = useState<{ quantity: string; unit: Unit }>(
    ingredient?.reorderLevel
      ? editable(ingredient.reorderLevel, ingredient.unit)
      : { quantity: '', unit: unitsFor(ingredient?.unit ?? 'G')[0]! },
  );
  const { busy, error, setError, run } = useAction();

  async function save() {
    const quantity = level.quantity.trim() ? parseQuantity(level.quantity) : 0;
    if (quantity === null) return setError('Enter the alert level as a number');
    const reorderLevel = toBaseQuantity(quantity, level.unit);
    const done = await run(() =>
      ingredient
        ? patch(`/inventory/ingredients/${ingredient.id}`, { name, reorderLevel })
        : post('/inventory/ingredients', { name, unit: base, reorderLevel }),
    );
    if (done) onClose();
  }

  async function archive() {
    if (!ingredient || !confirm(`Archive “${ingredient.name}”?`)) return;
    if (await run(() => del(`/inventory/ingredients/${ingredient.id}`))) onClose();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={ingredient ? ingredient.name : 'New ingredient'}
      footer={
        <>
          {ingredient && (
            <Button variant="ghost" className="mr-auto text-danger" onClick={() => void archive()}>
              Archive
            </Button>
          )}
          <Button onClick={() => void save()} disabled={busy || !name.trim()}>
            {ingredient ? 'Save' : 'Add ingredient'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        <Field label="Name" htmlFor="ing-name">
          <Input
            id="ing-name"
            maxLength={60}
            placeholder="e.g. Milk"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field
          label="Measured by"
          htmlFor="ing-unit"
          hint={ingredient ? 'Can’t change later: the stock history uses it' : undefined}
        >
          <Select
            id="ing-unit"
            value={base}
            disabled={!!ingredient}
            onChange={(e) => {
              const next = e.target.value as BaseUnit;
              setBase(next);
              setLevel({ quantity: level.quantity, unit: unitsFor(next)[0]! });
            }}
          >
            {(Object.keys(BASE_LABELS) as BaseUnit[]).map((u) => (
              <option key={u} value={u}>
                {BASE_LABELS[u]}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Alert when this much is left"
          htmlFor="ing-level"
          hint="Leave empty for no alert"
        >
          <QuantityInput label="Alert level" base={base} {...level} onChange={setLevel} />
        </Field>
      </div>
    </Dialog>
  );
}
