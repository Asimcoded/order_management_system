'use client';

import { formatINR, type ModifierGroupDto } from '@brewops/shared';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Field,
  Input,
} from '@brewops/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { parseRupees, rupeesText } from '@/components/menu-bits';
import { PageHeader, Spinner } from '@/components/no-access';
import { api, del, errorMessage, post, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';

/** Add-on groups such as “Milk” (choose 0–1) that items share. */
export default function AddOnsPage() {
  const { can } = useAuth();
  const groups = useQuery({
    queryKey: ['menu', 'modifier-groups'],
    queryFn: () => api<ModifierGroupDto[]>('/menu/modifier-groups'),
  });
  const [editing, setEditing] = useState<string | 'new' | null>(null);

  if (groups.isLoading) return <Spinner />;
  return (
    <>
      <PageHeader
        title="Add-ons"
        description="Options customers choose with an item, e.g. milk, extra shot, toppings."
        actions={
          can('menu.create') && <Button onClick={() => setEditing('new')}>New add-on group</Button>
        }
      />
      <div className="grid gap-4 md:grid-cols-2">
        {editing === 'new' && <GroupForm onDone={() => setEditing(null)} />}
        {groups.data?.map((g) =>
          editing === g.id ? (
            <GroupForm key={g.id} group={g} onDone={() => setEditing(null)} />
          ) : (
            <Card key={g.id}>
              <CardHeader>
                <CardTitle>{g.name}</CardTitle>
                <p className="text-sm text-muted-foreground">
                  Choose{' '}
                  {g.minSelect === g.maxSelect ? g.minSelect : `${g.minSelect}–${g.maxSelect}`} ·
                  used by {g.itemCount} items
                </p>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 text-sm">
                <ul className="flex flex-col gap-1">
                  {g.modifiers.map((m) => (
                    <li key={m.id} className="flex justify-between">
                      <span className={m.isAvailable ? '' : 'text-muted-foreground line-through'}>
                        {m.name}
                      </span>
                      <span>{m.pricePaise ? `+${formatINR(m.pricePaise)}` : 'free'}</span>
                    </li>
                  ))}
                </ul>
                {can('menu.update') && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    onClick={() => setEditing(g.id)}
                  >
                    Edit
                  </Button>
                )}
              </CardContent>
            </Card>
          ),
        )}
        {!groups.data?.length && editing !== 'new' && (
          <p className="text-sm text-muted-foreground">No add-on groups yet.</p>
        )}
      </div>
    </>
  );
}

interface Row {
  id?: string;
  name: string;
  price: string;
  isAvailable: boolean;
}

function GroupForm({ group, onDone }: { group?: ModifierGroupDto; onDone: () => void }) {
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const [name, setName] = useState(group?.name ?? '');
  const [min, setMin] = useState(group?.minSelect ?? 0);
  const [max, setMax] = useState(group?.maxSelect ?? 1);
  const [rows, setRows] = useState<Row[]>(
    group?.modifiers.map((m) => ({
      id: m.id,
      name: m.name,
      price: rupeesText(m.pricePaise),
      isAvailable: m.isAvailable,
    })) ?? [{ name: '', price: '0', isAvailable: true }],
  );
  const [error, setError] = useState<string | null>(null);
  const update = (i: number, change: Partial<Row>) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, ...change } : r)));

  async function save() {
    setError(null);
    const modifiers = rows.map((r) => ({
      id: r.id,
      name: r.name,
      pricePaise: parseRupees(r.price || '0'),
      isAvailable: r.isAvailable,
    }));
    if (modifiers.some((m) => m.pricePaise == null))
      return setError('Each option needs a price (0 if free)');
    try {
      const body = { name, minSelect: min, maxSelect: max, modifiers };
      if (group) await put(`/menu/modifier-groups/${group.id}`, body);
      else await post('/menu/modifier-groups', body);
      await queryClient.invalidateQueries({ queryKey: ['menu'] });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function archive() {
    if (!group || !confirm(`Archive “${group.name}”? It is removed from every item.`)) return;
    try {
      await del(`/menu/modifier-groups/${group.id}`);
      await queryClient.invalidateQueries({ queryKey: ['menu'] });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Card>
      <CardContent className="flex flex-col gap-3 pt-6 text-sm">
        {error && <Alert>{error}</Alert>}
        <Field label="Group name" htmlFor="group-name">
          <Input
            id="group-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Milk"
            maxLength={40}
          />
        </Field>
        <div className="flex gap-3">
          <Field label="Choose at least" htmlFor="group-min">
            <Input
              id="group-min"
              type="number"
              min={0}
              max={10}
              value={min}
              onChange={(e) => setMin(Number(e.target.value))}
            />
          </Field>
          <Field label="Choose at most" htmlFor="group-max">
            <Input
              id="group-max"
              type="number"
              min={1}
              max={20}
              value={max}
              onChange={(e) => setMax(Number(e.target.value))}
            />
          </Field>
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-medium">Options</legend>
          {rows.map((r, i) => (
            <div key={r.id ?? `new-${i}`} className="flex items-center gap-2">
              <Input
                aria-label={`Option ${i + 1}`}
                value={r.name}
                placeholder="e.g. Oat milk"
                onChange={(e) => update(i, { name: e.target.value })}
              />
              <Input
                aria-label={`Option ${i + 1} price`}
                className="w-24"
                inputMode="decimal"
                value={r.price}
                disabled={!!r.id && !can('menu.manage_pricing')}
                onChange={(e) => update(i, { price: e.target.value })}
              />
              <label className="flex items-center gap-1 whitespace-nowrap">
                <Checkbox
                  checked={r.isAvailable}
                  onChange={(e) => update(i, { isAvailable: e.target.checked })}
                />{' '}
                in stock
              </label>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Remove option ${i + 1}`}
                onClick={() => setRows(rows.filter((_, j) => j !== i))}
              >
                ✕
              </Button>
            </div>
          ))}
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            onClick={() => setRows([...rows, { name: '', price: '0', isAvailable: true }])}
          >
            Add option
          </Button>
        </fieldset>
        <div className="flex gap-2">
          <Button onClick={save}>{group ? 'Save' : 'Create group'}</Button>
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
          {group && can('menu.delete') && (
            <Button variant="ghost" className="ml-auto text-danger" onClick={archive}>
              Archive
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
