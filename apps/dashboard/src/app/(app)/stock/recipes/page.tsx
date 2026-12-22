'use client';

import {
  formatINR,
  formatQuantity,
  portion,
  portionCostPaise,
  type IngredientDto,
  type RecipeOverviewDto,
  type RecipePart,
} from '@brewops/shared';
import { Alert, Badge, Button, Card, Select, cn } from '@brewops/ui';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Dialog } from '@/components/dialog';
import { PageHeader, Spinner } from '@/components/no-access';
import { LinesEditor, editable, emptyLine, readLines, type Line } from '@/components/stock-bits';
import { api, errorMessage, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useAction, useIngredients } from '@/lib/stock';

type Item = RecipeOverviewDto['items'][number];
type Modifier = RecipeOverviewDto['modifiers'][number];

/** What each item, size and add-on uses, with its cost (TASKS P6-03). */
export default function RecipesPage() {
  const { can } = useAuth();
  const ingredients = useIngredients();
  const recipes = useQuery({
    queryKey: ['stock', 'recipes'],
    queryFn: () => api<RecipeOverviewDto>('/inventory/recipes'),
  });
  const [item, setItem] = useState<Item | null>(null);
  const [modifier, setModifier] = useState<Modifier | null>(null);

  if (recipes.isLoading || ingredients.isLoading) return <Spinner />;
  const failed = recipes.error ?? ingredients.error;
  if (failed || !recipes.data || !ingredients.data) return <Alert>{errorMessage(failed)}</Alert>;
  const { book, items, modifiers } = recipes.data;
  const list = ingredients.data;
  const byId = new Map(list.map((i) => [i.id, i]));
  const costOf = (id: string) => byId.get(id)?.costPaise ?? 0;
  const describe = (parts: readonly RecipePart[]) =>
    parts
      .map((p) => {
        const i = byId.get(p.ingredientId);
        return i ? `${i.name} ${formatQuantity(p.quantity, i.unit)}` : null;
      })
      .filter(Boolean)
      .join(', ');
  const edit = can('inventory.manage_recipes');

  return (
    <>
      <PageHeader
        title="Recipes"
        description="What one portion uses. Items without a recipe don’t touch the stock."
      />
      {!list.length && (
        <Alert tone="neutral" className="mb-4">
          Add ingredients first, then come back to write recipes.
        </Alert>
      )}
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-border text-left text-muted-foreground">
            <tr>
              <th className="px-4 py-3 font-medium">Item</th>
              <th className="px-4 py-3 font-medium">Uses</th>
              <th className="px-4 py-3 text-right font-medium">Cost</th>
              <th className="px-4 py-3 text-right font-medium">Of price</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {items.map((i) => {
              const sizes = i.variants.length
                ? i.variants.map((v) => ({
                    id: v.id,
                    label: v.name,
                    price: i.pricePaise + v.priceDeltaPaise,
                  }))
                : [{ id: null, label: null, price: i.pricePaise }];
              const costs = sizes.map((s) => {
                const uses = portion(book, { menuItemId: i.id, variantId: s.id });
                const cost = uses.size ? portionCostPaise(uses, costOf) : null;
                return { ...s, cost };
              });
              const has = costs.some((c) => c.cost !== null);
              return (
                <tr key={i.id} className="align-top">
                  <td className="px-4 py-2">
                    <span className="font-medium">{i.name}</span>
                    <p className="text-xs text-muted-foreground">{i.category}</p>
                  </td>
                  <td className="px-4 py-2">
                    {has ? (
                      <>
                        {describe(book.items[i.id]?.lines ?? [])}
                        {i.variants
                          .filter((v) => book.variants[v.id]?.length)
                          .map((v) => (
                            <p key={v.id} className="text-xs text-muted-foreground">
                              {v.name}: {describe(book.variants[v.id]!)}
                            </p>
                          ))}
                      </>
                    ) : (
                      <Badge>No recipe</Badge>
                    )}
                  </td>
                  <td className="px-4 py-2 text-right whitespace-nowrap tabular-nums">
                    {costs.map((c) => (
                      <div key={c.id}>
                        {c.label && has && (
                          <span className="text-xs text-muted-foreground">{c.label} </span>
                        )}
                        {c.cost === null ? '' : formatINR(c.cost)}
                      </div>
                    ))}
                  </td>
                  <td className="px-4 py-2 text-right tabular-nums">
                    {costs.map((c) => {
                      const share = c.cost && c.price ? Math.round((c.cost / c.price) * 100) : null;
                      return (
                        <div key={c.id} className={cn(share && share > 40 && 'text-danger')}>
                          {share === null ? '' : `${share}%`}
                        </div>
                      );
                    })}
                  </td>
                  <td className="px-4 py-2 text-right">
                    {edit && (
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Edit recipe of ${i.name}`}
                        onClick={() => setItem(i)}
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
        {!items.length && (
          <p className="p-4 text-sm text-muted-foreground">There is nothing on the menu yet.</p>
        )}
      </Card>

      {!!modifiers.length && (
        <>
          <h2 className="mt-8 mb-3 text-lg font-semibold">Add-ons</h2>
          <Card className="divide-y divide-border">
            {modifiers.map((m) => {
              const lines = book.modifiers[m.id] ?? [];
              return (
                <div key={m.id} className="flex items-center gap-3 px-4 py-2 text-sm">
                  <div className="flex-1">
                    <span className="font-medium">{m.name}</span>{' '}
                    <span className="text-xs text-muted-foreground">{m.group}</span>
                    <p className="text-muted-foreground">
                      {lines
                        .map((l) =>
                          l.replacesIngredientId
                            ? `${byId.get(l.ingredientId)?.name} instead of ${byId.get(l.replacesIngredientId)?.name}`
                            : `+ ${describe([l])}`,
                        )
                        .join(', ') || 'No recipe'}
                    </p>
                  </div>
                  {edit && (
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={`Edit recipe of ${m.name}`}
                      onClick={() => setModifier(m)}
                    >
                      Edit
                    </Button>
                  )}
                </div>
              );
            })}
          </Card>
        </>
      )}
      {item && (
        <ItemRecipeDialog
          item={item}
          book={book}
          ingredients={list}
          onClose={() => setItem(null)}
        />
      )}
      {modifier && (
        <ModifierRecipeDialog
          modifier={modifier}
          book={book}
          ingredients={list}
          onClose={() => setModifier(null)}
        />
      )}
    </>
  );
}

interface EditorProps {
  book: RecipeOverviewDto['book'];
  ingredients: IngredientDto[];
  onClose: () => void;
}
const WIDE = 'w-[min(44rem,calc(100vw-2rem))]';

function toLines(parts: readonly RecipePart[], ingredients: IngredientDto[]): Line[] {
  return parts.map((p) => {
    const unit = ingredients.find((i) => i.id === p.ingredientId)?.unit ?? 'G';
    return { ingredientId: p.ingredientId, ...editable(p.quantity, unit) };
  });
}

function ItemRecipeDialog({ item, book, ingredients, onClose }: EditorProps & { item: Item }) {
  const [lines, setLines] = useState(() => {
    const now = toLines(book.items[item.id]?.lines ?? [], ingredients);
    return now.length ? now : [emptyLine()];
  });
  const [sizes, setSizes] = useState<Record<string, Line[]>>(() =>
    Object.fromEntries(
      item.variants.map((v) => [v.id, toLines(book.variants[v.id] ?? [], ingredients)]),
    ),
  );
  const { busy, error, setError, run } = useAction();

  async function save() {
    const own = readLines(lines);
    if (typeof own === 'string') return setError(own);
    const variants = [];
    for (const v of item.variants) {
      const read = readLines(sizes[v.id] ?? [], { allowZero: true });
      if (typeof read === 'string') return setError(`${v.name}: ${read}`);
      variants.push({ variantId: v.id, lines: read });
    }
    const body = { lines: own, variants };
    if (await run(() => put(`/inventory/recipes/items/${item.id}`, body))) onClose();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Recipe: ${item.name}`}
      className={WIDE}
      footer={
        <Button onClick={() => void save()} disabled={busy}>
          Save recipe
        </Button>
      }
    >
      <div className="flex flex-col gap-6">
        {error && <Alert>{error}</Alert>}
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">
            {item.variants.length ? 'Every size uses' : 'One portion uses'}
          </h3>
          <LinesEditor
            lines={lines}
            onChange={setLines}
            ingredients={ingredients}
            blank={emptyLine}
          />
        </section>
        {item.variants.map((v) => (
          <section key={v.id} className="flex flex-col gap-2" aria-label={v.name}>
            <h3 className="text-sm font-medium">
              {v.name}: only what is different{' '}
              <span className="font-normal text-muted-foreground">(0 = not used)</span>
            </h3>
            <LinesEditor
              name={`${v.name} ingredient`}
              lines={sizes[v.id] ?? []}
              onChange={(next) => setSizes({ ...sizes, [v.id]: next })}
              ingredients={ingredients}
              blank={emptyLine}
              addLabel="Add a difference"
            />
          </section>
        ))}
      </div>
    </Dialog>
  );
}

interface ModifierLine extends Line {
  replaces: string;
}

function ModifierRecipeDialog({
  modifier,
  book,
  ingredients,
  onClose,
}: EditorProps & { modifier: Modifier }) {
  const blank = (): ModifierLine => ({ ...emptyLine(), replaces: '' });
  const [lines, setLines] = useState<ModifierLine[]>(() => {
    const parts = book.modifiers[modifier.id] ?? [];
    const now = toLines(parts, ingredients).map((l, i) => ({
      ...l,
      replaces: parts[i]!.replacesIngredientId ?? '',
    }));
    return now.length ? now : [blank()];
  });
  const { busy, error, setError, run } = useAction();

  async function save() {
    const read = readLines(
      lines.map((l) => (l.replaces ? { ...l, quantity: '0' } : l)),
      { allowZero: true },
    );
    if (typeof read === 'string') return setError(read);
    if (read.some((l) => !l.replaces && l.quantity === 0)) {
      return setError('Enter an amount in every row');
    }
    const body = {
      lines: read.map(({ replaces, ...l }) => ({ ...l, replacesIngredientId: replaces || null })),
    };
    if (await run(() => put(`/inventory/recipes/modifiers/${modifier.id}`, body))) onClose();
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Recipe: ${modifier.name}`}
      className={WIDE}
      footer={
        <Button onClick={() => void save()} disabled={busy}>
          Save recipe
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        <p className="text-sm text-muted-foreground">
          An add-on either adds an amount (extra shot: 18 g coffee) or takes the place of something
          (oat milk instead of milk: as much as the size would use).
        </p>
        <LinesEditor
          lines={lines}
          onChange={setLines}
          ingredients={ingredients}
          blank={blank}
          hideQuantity={(l) => !!l.replaces}
          extra={(line, update, i) => (
            <Select
              aria-label={`Ingredient ${i + 1} instead of`}
              className="w-auto min-w-40"
              value={line.replaces}
              onChange={(e) => update({ replaces: e.target.value })}
            >
              <option value="">is added</option>
              {ingredients
                .filter((x) => x.id !== line.ingredientId)
                .map((x) => (
                  <option key={x.id} value={x.id}>
                    instead of {x.name}
                  </option>
                ))}
            </Select>
          )}
        />
      </div>
    </Dialog>
  );
}
