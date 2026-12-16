'use client';

import {
  ALLERGENS,
  CHANNEL_LABELS,
  DIET_LABELS,
  DIET_TYPES,
  IMAGE_CONTENT_TYPES,
  IMAGE_MAX_BYTES,
  MENU_CHANNELS,
  formatINR,
  type CategoryDto,
  type MenuItemDto,
  type ModifierGroupDto,
  type TaxClassDto,
  type UploadTicketDto,
} from '@brewops/shared';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Field,
  Input,
  Select,
} from '@brewops/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { DietMark, parseRupees, rupeesText } from '@/components/menu-bits';
import { PageHeader, Spinner } from '@/components/no-access';
import { api, del, errorMessage, patch, post, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

export default function ItemPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <ItemLoader />
    </Suspense>
  );
}

function ItemLoader() {
  const { id } = useParams<{ id: string }>();
  const isNew = id === 'new';
  const item = useQuery({
    queryKey: ['menu', 'items', id],
    queryFn: () => api<MenuItemDto>(`/menu/items/${id}`),
    enabled: !isNew,
  });
  const categories = useQuery({
    queryKey: ['menu', 'categories'],
    queryFn: () => api<CategoryDto[]>('/menu/categories'),
  });
  const taxes = useQuery({
    queryKey: ['menu', 'tax-classes'],
    queryFn: () => api<TaxClassDto[]>('/menu/tax-classes'),
  });
  const groups = useQuery({
    queryKey: ['menu', 'modifier-groups'],
    queryFn: () => api<ModifierGroupDto[]>('/menu/modifier-groups'),
  });
  if (item.isLoading || categories.isLoading || taxes.isLoading || groups.isLoading)
    return <Spinner />;
  return (
    <ItemEditor
      key={item.data?.id ?? 'new'}
      initial={item.data}
      categories={categories.data ?? []}
      taxes={(taxes.data ?? []).filter((t) => t.isActive)}
      groups={groups.data ?? []}
    />
  );
}

interface VariantRow {
  id?: string;
  name: string;
  extra: string;
  isAvailable: boolean;
}

function ItemEditor({
  initial,
  categories,
  taxes,
  groups,
}: {
  initial?: MenuItemDto;
  categories: CategoryDto[];
  taxes: TaxClassDto[];
  groups: ModifierGroupDto[];
}) {
  const router = useRouter();
  const search = useSearchParams();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const editable = initial ? can('menu.update') : can('menu.create');
  const pricing = !initial || can('menu.manage_pricing');

  const [form, setForm] = useState({
    name: initial?.name ?? '',
    categoryId: initial?.categoryId ?? search.get('category') ?? categories[0]?.id ?? '',
    description: initial?.description ?? '',
    price: rupeesText(initial?.pricePaise),
    cost: rupeesText(initial?.costPaise),
    taxClassId: initial?.taxClassId ?? taxes.find((t) => t.isDefault)?.id ?? taxes[0]?.id ?? '',
    dietType: initial?.dietType ?? 'VEG',
    tags: initial?.tags.join(', ') ?? '',
    from: initial?.availableFrom ?? '',
    to: initial?.availableTo ?? '',
  });
  const [allergens, setAllergens] = useState<string[]>(initial?.allergens ?? []);
  const [channels, setChannels] = useState<string[]>(initial?.channels ?? [...MENU_CHANNELS]);
  const [days, setDays] = useState<string[]>(initial?.availableDays ?? []);
  const [variants, setVariants] = useState<VariantRow[]>(
    initial?.variants.map((v) => ({
      id: v.id,
      name: v.name,
      extra: rupeesText(v.priceDeltaPaise),
      isAvailable: v.isAvailable,
    })) ?? [],
  );
  const [groupIds, setGroupIds] = useState<string[]>(initial?.modifierGroupIds ?? []);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setSaved(false);
  };
  const toggle = (list: string[], value: string, on: boolean) =>
    on ? [...list, value] : list.filter((x) => x !== value);

  async function save() {
    setError(null);
    const pricePaise = parseRupees(form.price);
    const costPaise = parseRupees(form.cost);
    if (pricePaise == null) return setError('Enter a price, e.g. 150 or 150.50');
    if (costPaise === undefined) return setError('Cost must be an amount in rupees, or empty');
    const sizes = variants.map((v) => ({ ...v, delta: parseRupees(v.extra || '0') }));
    if (sizes.some((v) => v.delta == null))
      return setError('Each size needs an extra price (0 if none)');

    const body = {
      categoryId: form.categoryId,
      name: form.name,
      description: form.description,
      pricePaise,
      costPaise,
      taxClassId: form.taxClassId,
      dietType: form.dietType,
      tags: form.tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      allergens,
      channels,
      availableDays: days,
      availableFrom: form.from || null,
      availableTo: form.to || null,
      variants: sizes.map((v) => ({
        id: v.id,
        name: v.name,
        priceDeltaPaise: v.delta!,
        isAvailable: v.isAvailable,
      })),
      modifierGroupIds: groupIds,
    };
    setBusy(true);
    try {
      const result = initial
        ? await patch<MenuItemDto>(`/menu/items/${initial.id}`, body)
        : await post<MenuItemDto>('/menu/items', body);
      await queryClient.invalidateQueries({ queryKey: ['menu'] });
      setSaved(true);
      if (!initial) router.replace(`/menu/items/${result.id}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function archive() {
    if (!initial || !confirm(`Archive “${initial.name}”? It leaves the menu; past bills keep it.`))
      return;
    try {
      await del(`/menu/items/${initial.id}`);
      await queryClient.invalidateQueries({ queryKey: ['menu'] });
      router.push('/menu');
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <>
      <PageHeader
        title={initial ? initial.name : 'New item'}
        actions={
          <>
            {initial && can('menu.delete') && !initial.archivedAt && (
              <Button variant="outline" onClick={archive}>
                Archive
              </Button>
            )}
            {editable && (
              <Button onClick={save} disabled={busy}>
                {initial ? 'Save item' : 'Create item'}
              </Button>
            )}
          </>
        }
      />
      {error && <Alert className="mb-4">{error}</Alert>}
      {saved && (
        <Alert tone="success" className="mb-4">
          Saved
        </Alert>
      )}
      {initial?.archivedAt && (
        <Alert className="mb-4">This item is archived. Restore it from the menu page.</Alert>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Item</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" htmlFor="name" className="sm:col-span-2">
              <Input
                id="name"
                value={form.name}
                onChange={set('name')}
                maxLength={80}
                disabled={!editable}
              />
            </Field>
            <Field label="Category" htmlFor="category">
              <Select
                id="category"
                value={form.categoryId}
                onChange={set('categoryId')}
                disabled={!editable}
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Food type" htmlFor="diet">
              <div className="flex items-center gap-2">
                <DietMark type={form.dietType} />
                <Select
                  id="diet"
                  value={form.dietType}
                  onChange={set('dietType')}
                  disabled={!editable}
                >
                  {DIET_TYPES.map((d) => (
                    <option key={d} value={d}>
                      {DIET_LABELS[d]}
                    </option>
                  ))}
                </Select>
              </div>
            </Field>
            <Field label="Description" htmlFor="description" className="sm:col-span-2">
              <Input
                id="description"
                value={form.description}
                onChange={set('description')}
                maxLength={500}
                disabled={!editable}
              />
            </Field>
            <Field
              label="Tags"
              htmlFor="tags"
              hint="Comma separated, e.g. bestseller, spicy"
              className="sm:col-span-2"
            >
              <Input id="tags" value={form.tags} onChange={set('tags')} disabled={!editable} />
            </Field>
            <fieldset className="sm:col-span-2">
              <legend className="mb-2 text-sm font-medium">Allergens</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
                {ALLERGENS.map((a) => (
                  <label key={a} className="flex items-center gap-1.5">
                    <Checkbox
                      checked={allergens.includes(a)}
                      disabled={!editable}
                      onChange={(e) => setAllergens(toggle(allergens, a, e.target.checked))}
                    />
                    {a}
                  </label>
                ))}
              </div>
            </fieldset>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Price & tax</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Price (₹)"
              htmlFor="price"
              hint={pricing ? undefined : 'Changing prices needs “Manage pricing”'}
            >
              <Input
                id="price"
                inputMode="decimal"
                value={form.price}
                onChange={set('price')}
                disabled={!editable || !pricing}
              />
            </Field>
            <Field label="Cost (₹, internal)" htmlFor="cost" hint="Never shown to customers">
              <Input
                id="cost"
                inputMode="decimal"
                value={form.cost}
                onChange={set('cost')}
                disabled={!editable || !pricing}
              />
            </Field>
            <Field label="Tax class" htmlFor="tax" className="sm:col-span-2">
              <Select
                id="tax"
                value={form.taxClassId}
                onChange={set('taxClassId')}
                disabled={!editable || !pricing}
              >
                {taxes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} · {t.rateBp / 100}% · SAC/HSN {t.sacHsnCode}
                  </option>
                ))}
              </Select>
            </Field>
            <fieldset className="sm:col-span-2">
              <legend className="mb-2 text-sm font-medium">Sizes</legend>
              <div className="flex flex-col gap-2">
                {variants.map((v, i) => (
                  <div key={v.id ?? `new-${i}`} className="flex items-center gap-2">
                    <Input
                      aria-label={`Size ${i + 1} name`}
                      placeholder="e.g. Medium"
                      value={v.name}
                      disabled={!editable}
                      onChange={(e) =>
                        setVariants(
                          variants.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                        )
                      }
                    />
                    <Input
                      aria-label={`Size ${i + 1} extra price`}
                      placeholder="+₹"
                      className="w-28"
                      inputMode="decimal"
                      value={v.extra}
                      disabled={!editable || !pricing}
                      onChange={(e) =>
                        setVariants(
                          variants.map((x, j) => (j === i ? { ...x, extra: e.target.value } : x)),
                        )
                      }
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Remove size ${i + 1}`}
                      disabled={!editable}
                      onClick={() => setVariants(variants.filter((_, j) => j !== i))}
                    >
                      ✕
                    </Button>
                  </div>
                ))}
                {editable && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    onClick={() =>
                      setVariants([...variants, { name: '', extra: '0', isAvailable: true }])
                    }
                  >
                    Add size
                  </Button>
                )}
                {!!variants.length && (
                  <p className="text-xs text-muted-foreground">
                    Extra price is added to the item price; customers must pick a size.
                  </p>
                )}
              </div>
            </fieldset>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Add-ons</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-sm">
            {groups.map((g) => (
              <label key={g.id} className="flex items-center gap-2">
                <Checkbox
                  checked={groupIds.includes(g.id)}
                  disabled={!editable}
                  onChange={(e) => setGroupIds(toggle(groupIds, g.id, e.target.checked))}
                />
                <span className="font-medium">{g.name}</span>
                <span className="text-muted-foreground">
                  choose {g.minSelect}–{g.maxSelect} · {g.modifiers.map((m) => m.name).join(', ')}
                </span>
              </label>
            ))}
            {!groups.length && (
              <p className="text-muted-foreground">No add-on groups yet (Add-ons tab).</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Where and when</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 text-sm">
            <div className="flex flex-wrap gap-4">
              {MENU_CHANNELS.map((ch) => (
                <label key={ch} className="flex items-center gap-2">
                  <Checkbox
                    checked={channels.includes(ch)}
                    disabled={!editable}
                    onChange={(e) => setChannels(toggle(channels, ch, e.target.checked))}
                  />
                  {CHANNEL_LABELS[ch]}
                </label>
              ))}
            </div>
            <div className="flex items-center gap-2">
              Only between
              <Input
                type="time"
                aria-label="Available from"
                value={form.from}
                onChange={set('from')}
                disabled={!editable}
                className="w-32"
              />
              and
              <Input
                type="time"
                aria-label="Available until"
                value={form.to}
                onChange={set('to')}
                disabled={!editable}
                className="w-32"
              />
              <span className="text-muted-foreground">(IST, optional)</span>
            </div>
            <div className="flex flex-wrap gap-3">
              {DAYS.map((d) => (
                <label key={d} className="flex items-center gap-1.5">
                  <Checkbox
                    checked={days.includes(d)}
                    disabled={!editable}
                    onChange={(e) => setDays(toggle(days, d, e.target.checked))}
                  />
                  {d}
                </label>
              ))}
              <span className="text-muted-foreground">No days ticked = every day</span>
            </div>
          </CardContent>
        </Card>

        {initial && <PhotoCard item={initial} editable={editable} />}
        {initial && can('menu.manage_pricing') && <OutletPrices item={initial} />}
      </div>
    </>
  );
}

/** Upload: ask the API for a signed URL, send the file straight to storage, then attach it. */
function PhotoCard({ item, editable }: { item: MenuItemDto; editable: boolean }) {
  const queryClient = useQueryClient();
  const [image, setImage] = useState(item.image);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    if (!(IMAGE_CONTENT_TYPES as readonly string[]).includes(file.type))
      return setError('Choose a JPG, PNG or WebP picture');
    if (file.size > IMAGE_MAX_BYTES) return setError('Pictures can be at most 5 MB');
    try {
      setStatus('Uploading…');
      const ticket = await post<UploadTicketDto>(`/menu/items/${item.id}/image-upload`, {
        contentType: file.type,
        size: file.size,
      });
      const res = await fetch(ticket.uploadUrl, {
        method: 'PUT',
        headers: ticket.headers,
        body: file,
      });
      if (!res.ok) throw new Error('The upload was refused. Try again.');
      setStatus('Processing…');
      const updated = await put<MenuItemDto>(`/menu/items/${item.id}/image`, {
        uploadKey: ticket.key,
      });
      setImage(updated.image);
      await queryClient.invalidateQueries({ queryKey: ['menu'] });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setStatus(null);
    }
  }

  async function remove() {
    try {
      const updated = await del<MenuItemDto>(`/menu/items/${item.id}/image`);
      setImage(updated.image);
      await queryClient.invalidateQueries({ queryKey: ['menu'] });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Photo</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {error && <Alert>{error}</Alert>}
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={image.large} alt={item.name} className="max-h-64 rounded-xl object-contain" />
        ) : (
          <p className="text-muted-foreground">No photo yet. JPG, PNG or WebP, up to 5 MB.</p>
        )}
        {editable && (
          <div className="flex items-center gap-2">
            <label className="cursor-pointer rounded-xl border border-border px-4 py-2 font-medium hover:bg-muted">
              {image ? 'Replace photo' : 'Add photo'}
              <input
                type="file"
                accept={IMAGE_CONTENT_TYPES.join(',')}
                className="sr-only"
                disabled={!!status}
                onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
              />
            </label>
            {image && (
              <Button variant="ghost" size="sm" onClick={remove}>
                Remove
              </Button>
            )}
            {status && <span className="text-muted-foreground">{status}</span>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Each outlet can charge its own price (TC-MENU-08). Empty = the menu price. */
function OutletPrices({ item }: { item: MenuItemDto }) {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(item.overrides.map((o) => [o.outletId, rupeesText(o.pricePaise)])),
  );
  const [message, setMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  if (!me || me.outlets.length < 2) return null;

  async function save(outletId: string) {
    const pricePaise = parseRupees(values[outletId] ?? '');
    if (pricePaise === undefined)
      return setMessage({ tone: 'danger', text: 'Enter an amount in rupees, or leave it empty' });
    const isAvailable = item.overrides.find((o) => o.outletId === outletId)?.isAvailable ?? null;
    try {
      await put(`/menu/items/${item.id}/outlets/${outletId}`, { pricePaise, isAvailable });
      await queryClient.invalidateQueries({ queryKey: ['menu'] });
      setMessage({ tone: 'success', text: 'Outlet price saved' });
    } catch (err) {
      setMessage({ tone: 'danger', text: errorMessage(err) });
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Outlet prices</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {me.outlets.map((o) => (
          <div key={o.id} className="flex items-center gap-3">
            <span className="flex-1">{o.name}</span>
            <Input
              aria-label={`Price at ${o.name}`}
              placeholder={formatINR(item.pricePaise)}
              inputMode="decimal"
              className="w-32"
              value={values[o.id] ?? ''}
              onChange={(e) => setValues({ ...values, [o.id]: e.target.value })}
            />
            <Button size="sm" variant="outline" onClick={() => save(o.id)}>
              Save
            </Button>
          </div>
        ))}
        <p className="text-xs text-muted-foreground">
          Leave empty to use the menu price. <Badge>Sizes and add-ons</Badge> add to the outlet
          price.
        </p>
      </CardContent>
    </Card>
  );
}
