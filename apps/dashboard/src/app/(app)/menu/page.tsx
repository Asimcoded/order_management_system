'use client';

import { describeSchedule, formatINR, type CategoryDto, type MenuItemDto } from '@brewops/shared';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Field,
  Input,
  Select,
  buttonVariants,
  cn,
} from '@brewops/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useMemo, useState, type FormEvent } from 'react';
import { DietMark, Switch } from '@/components/menu-bits';
import { PageHeader, Spinner } from '@/components/no-access';
import { api, del, errorMessage, patch, post, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const ALL = 'all';

/** Menu: categories (drag to reorder) and their items, with sold-out switches (TASKS P2-06). */
export default function MenuPage() {
  const { can, me, outletId } = useAuth();
  const queryClient = useQueryClient();
  const categories = useQuery({
    queryKey: ['menu', 'categories'],
    queryFn: () => api<CategoryDto[]>('/menu/categories'),
  });
  const items = useQuery({
    queryKey: ['menu', 'items'],
    queryFn: () => api<MenuItemDto[]>('/menu/items'),
  });
  const archived = useQuery({
    queryKey: ['menu', 'items', 'archived'],
    queryFn: () => api<MenuItemDto[]>('/menu/items?archived=true'),
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [scope, setScope] = useState<string>(outletId ?? ALL);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<CategoryDto | 'new' | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);

  const list = categories.data ?? [];
  const selected = list.find((c) => c.id === selectedId) ?? list[0];
  const inCategory = useMemo(
    () => (items.data ?? []).filter((i) => i.categoryId === selected?.id),
    [items.data, selected?.id],
  );
  const lockedOutlet = me?.lockedOutletId ?? null;
  const scopeOutlet = lockedOutlet ?? (scope === ALL ? null : scope);

  const soldOut = (item: MenuItemDto) => {
    const own = scopeOutlet
      ? item.overrides.find((o) => o.outletId === scopeOutlet)?.isAvailable
      : null;
    return !(own ?? item.isAvailable);
  };
  /** Ingredients for not one portion are left: in the chosen outlet, or in every outlet */
  const stockOut = (item: MenuItemDto) =>
    scopeOutlet
      ? item.stockOutOutletIds.includes(scopeOutlet)
      : !!me?.outlets.length && me.outlets.every((o) => item.stockOutOutletIds.includes(o.id));
  const forced = (item: MenuItemDto) =>
    item.overrides.some(
      (o) => o.ignoreStock && (!scopeOutlet || o.outletId === scopeOutlet) && stockOut(item),
    );

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
      await queryClient.invalidateQueries({ queryKey: ['menu'] });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const setAvailable = (ids: string[], isAvailable: boolean) =>
    run(async () => {
      await post('/menu/items/availability', { itemIds: ids, isAvailable, outletId: scopeOutlet });
      setChecked(new Set());
    });

  function reorderCategories(targetId: string) {
    if (!dragged || dragged === targetId) return;
    const ids = list.map((c) => c.id).filter((id) => id !== dragged);
    ids.splice(ids.indexOf(targetId), 0, dragged);
    void run(() => put('/menu/categories/order', { ids }));
  }

  function move(id: string, by: -1 | 1) {
    const ids = list.map((c) => c.id);
    const from = ids.indexOf(id);
    const to = from + by;
    if (to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to]!, ids[from]!];
    void run(() => put('/menu/categories/order', { ids }));
  }

  if (categories.isLoading || items.isLoading) return <Spinner />;

  return (
    <>
      <PageHeader
        title="Menu"
        description="What customers and the counter can order. Changes show everywhere straight away."
        actions={
          can('menu.create') &&
          selected && (
            <Link href={`/menu/items/new?category=${selected.id}`} className={buttonVariants()}>
              New item
            </Link>
          )
        }
      />
      {error && <Alert className="mb-4">{error}</Alert>}

      <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
        <aside className="flex flex-col gap-3">
          <Card className="divide-y divide-border" aria-label="Categories">
            {list.map((c, index) => (
              <div
                key={c.id}
                draggable={can('menu.update')}
                onDragStart={() => setDragged(c.id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => reorderCategories(c.id)}
                className={cn('flex items-center gap-2 p-3', c.id === selected?.id && 'bg-muted')}
              >
                <button
                  type="button"
                  className="flex flex-1 flex-col items-start text-left"
                  onClick={() => {
                    setSelectedId(c.id);
                    setChecked(new Set());
                  }}
                >
                  <span className="font-medium">
                    {c.name} {!c.isActive && <Badge tone="warning">hidden</Badge>}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {c.itemCount} items{describeSchedule(c) ? ` · ${describeSchedule(c)}` : ''}
                  </span>
                </button>
                {can('menu.update') && (
                  <div className="flex flex-col">
                    <button
                      type="button"
                      aria-label={`Move ${c.name} up`}
                      disabled={index === 0}
                      onClick={() => move(c.id, -1)}
                      className="px-1 text-xs text-muted-foreground disabled:opacity-30"
                    >
                      ▲
                    </button>
                    <button
                      type="button"
                      aria-label={`Move ${c.name} down`}
                      disabled={index === list.length - 1}
                      onClick={() => move(c.id, 1)}
                      className="px-1 text-xs text-muted-foreground disabled:opacity-30"
                    >
                      ▼
                    </button>
                  </div>
                )}
              </div>
            ))}
            {!list.length && (
              <p className="p-3 text-sm text-muted-foreground">No categories yet.</p>
            )}
          </Card>
          {can('menu.create') && (
            <Button variant="outline" onClick={() => setEditing('new')}>
              New category
            </Button>
          )}
          {editing && (
            <CategoryForm
              category={editing === 'new' ? null : editing}
              onDone={() => setEditing(null)}
              run={run}
            />
          )}
        </aside>

        <section className="flex flex-col gap-4">
          {selected && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold">{selected.name}</h2>
                {can('menu.update') && (
                  <Button variant="ghost" size="sm" onClick={() => setEditing(selected)}>
                    Edit category
                  </Button>
                )}
                {can('menu.delete') && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      confirm(`Archive “${selected.name}”?`) &&
                      run(() => del(`/menu/categories/${selected.id}`))
                    }
                  >
                    Archive
                  </Button>
                )}
              </div>
              {can('menu.toggle_availability') && !lockedOutlet && (
                <label className="flex items-center gap-2 text-sm">
                  Sold-out switches apply to
                  <Select
                    aria-label="Sold out applies to"
                    value={scope}
                    onChange={(e) => setScope(e.target.value)}
                    className="h-9 w-auto"
                  >
                    {me?.outlets.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                    <option value={ALL}>All outlets</option>
                  </Select>
                </label>
              )}
            </div>
          )}

          {checked.size > 0 && (
            <div className="flex items-center gap-2 rounded-xl bg-muted p-3 text-sm">
              {checked.size} selected
              <Button size="sm" variant="danger" onClick={() => setAvailable([...checked], false)}>
                Mark sold out
              </Button>
              <Button size="sm" variant="outline" onClick={() => setAvailable([...checked], true)}>
                Back on
              </Button>
            </div>
          )}

          <Card className="divide-y divide-border">
            {inCategory.map((item) => {
              const noStock = stockOut(item) && !forced(item);
              const out = soldOut(item) || noStock;
              const outletPrice = scopeOutlet
                ? item.overrides.find((o) => o.outletId === scopeOutlet)?.pricePaise
                : null;
              return (
                <div key={item.id} className="flex items-center gap-3 p-3">
                  {can('menu.toggle_availability') && (
                    <Checkbox
                      aria-label={`Select ${item.name}`}
                      checked={checked.has(item.id)}
                      onChange={(e) => {
                        const next = new Set(checked);
                        if (e.target.checked) next.add(item.id);
                        else next.delete(item.id);
                        setChecked(next);
                      }}
                    />
                  )}
                  {item.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={item.image.thumb}
                      alt=""
                      className="size-12 rounded-lg object-cover"
                    />
                  ) : (
                    <div className="size-12 rounded-lg bg-muted" />
                  )}
                  <Link href={`/menu/items/${item.id}`} className="flex flex-1 flex-col">
                    <span className="flex items-center gap-2 font-medium">
                      <DietMark type={item.dietType} /> {item.name}
                      {out && (
                        <Badge tone="danger">
                          {noStock && !soldOut(item) ? 'Out of ingredients' : 'Sold out'}
                        </Badge>
                      )}
                      {!out && forced(item) && (
                        <Badge tone="warning">Sold although ingredients ran out</Badge>
                      )}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      {formatINR(outletPrice ?? item.pricePaise)}
                      {outletPrice != null && ' (this outlet)'}
                      {item.variants.length > 0 &&
                        ` · ${item.variants.map((v) => v.name).join(' / ')}`}
                      {describeSchedule(item) && ` · ${describeSchedule(item)}`}
                    </span>
                  </Link>
                  {can('menu.toggle_availability') && (
                    <Switch
                      label={`${item.name} available`}
                      checked={!out}
                      onChange={(on) => setAvailable([item.id], on)}
                    />
                  )}
                </div>
              );
            })}
            {selected && !inCategory.length && (
              <p className="p-4 text-sm text-muted-foreground">No items in this category yet.</p>
            )}
            {!selected && (
              <p className="p-4 text-sm text-muted-foreground">
                Start by adding a category, e.g. “Coffee”.
              </p>
            )}
          </Card>

          {!!archived.data?.length && (
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground">
                Archived items ({archived.data.length})
              </summary>
              <Card className="mt-2 divide-y divide-border">
                {archived.data.map((item) => (
                  <div key={item.id} className="flex items-center justify-between p-3">
                    <span>{item.name}</span>
                    {can('menu.delete') && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => run(() => post(`/menu/items/${item.id}/restore`))}
                      >
                        Restore
                      </Button>
                    )}
                  </div>
                ))}
              </Card>
            </details>
          )}
        </section>
      </div>
    </>
  );
}

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

function CategoryForm({
  category,
  onDone,
  run,
}: {
  category: CategoryDto | null;
  onDone: () => void;
  run: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const [days, setDays] = useState<string[]>(category?.availableDays ?? []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const from = String(f.get('from') || '') || null;
    const to = String(f.get('to') || '') || null;
    const body = {
      name: String(f.get('name')),
      description: String(f.get('description') ?? ''),
      isActive: f.get('isActive') === 'on',
      availableDays: days,
      availableFrom: from,
      availableTo: to,
    };
    await run(async () => {
      if (category) await patch(`/menu/categories/${category.id}`, body);
      else await post('/menu/categories', body);
      onDone();
    });
  }

  return (
    <Card className="p-4">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label="Category name" htmlFor="cat-name">
          <Input id="cat-name" name="name" defaultValue={category?.name} required maxLength={60} />
        </Field>
        <Field label="Description" htmlFor="cat-desc">
          <Input
            id="cat-desc"
            name="description"
            defaultValue={category?.description ?? ''}
            maxLength={200}
          />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox name="isActive" defaultChecked={category?.isActive ?? true} /> Show on the menu
        </label>
        <fieldset className="flex flex-col gap-2 text-sm">
          <legend className="mb-1 font-medium">Only at these times (optional)</legend>
          <div className="flex gap-2">
            <Input
              type="time"
              name="from"
              aria-label="From"
              defaultValue={category?.availableFrom ?? ''}
            />
            <Input
              type="time"
              name="to"
              aria-label="To"
              defaultValue={category?.availableTo ?? ''}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            {DAYS.map((d) => (
              <label key={d} className="flex items-center gap-1">
                <Checkbox
                  checked={days.includes(d)}
                  onChange={(e) =>
                    setDays(e.target.checked ? [...days, d] : days.filter((x) => x !== d))
                  }
                />
                {d}
              </label>
            ))}
          </div>
          <span className="text-xs text-muted-foreground">No days ticked = every day.</span>
        </fieldset>
        <div className="flex gap-2">
          <Button type="submit">{category ? 'Save' : 'Add category'}</Button>
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
