'use client';

import {
  formatINR,
  type PublicMenuDto,
  type PublicMenuItemDto,
  type PublicTableDto,
} from '@brewops/shared';
import { Alert, Button, Input, cn } from '@brewops/ui';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useDeferredValue, useMemo, useState } from 'react';
import { useApi } from '../lib/api';
import { cartKey, useCart } from '../lib/cart';
import { DietMark } from './bits';
import { Checkout } from './checkout';
import { ItemDialog } from './item-dialog';

/** Sold-out items and opening hours stay current while the page is open */
const REFRESH_MS = 60_000;

/** Why this outlet can't take an order now, or null */
function closedReason(outlet: PublicMenuDto['outlet'], table: boolean): string | null {
  if (!outlet.open) {
    return `Closed now.${outlet.opensAt ? ` Opens ${outlet.opensAt}.` : ''} You can still look at the menu.`;
  }
  if (table) {
    return outlet.acceptsTableOrders ? null : 'Please order at the counter. Here is the menu.';
  }
  return outlet.acceptsOnlineOrders && outlet.onlinePayments
    ? null
    : 'We aren’t taking online orders right now. Here is the menu.';
}

/** Menu and checkout for pickup (/{outlet}) and for a table (/{outlet}/t/{code}). */
export function Ordering({
  outlet: slug,
  tableCode,
  initialMenu,
  title,
}: {
  outlet: string;
  tableCode?: string;
  initialMenu?: PublicMenuDto;
  /** The café's name; without it, the outlet's */
  title?: string;
}) {
  const table = useApi<PublicTableDto>(tableCode ? `/tables/${tableCode}` : null);
  const menu = useApi<PublicMenuDto>(
    `/outlets/${slug}/menu?channel=${tableCode ? 'TABLE' : 'ONLINE'}`,
    REFRESH_MS,
    initialMenu,
  );
  const cart = useCart(cartKey(slug, tableCode), menu.data);
  const router = useRouter();
  const checkingOut = useSearchParams().get('step') === 'checkout';
  const base = tableCode ? `/${slug}/t/${tableCode}` : `/${slug}`;

  const cafe = menu.data?.outlet;
  const error = table.error ?? menu.error;
  if (error) {
    return (
      <main className="mx-auto flex max-w-md flex-col gap-4 px-4 py-16">
        <Alert>
          {error.status === 404 && tableCode && table.error
            ? 'This table code no longer works. Please ask the staff.'
            : error.status === 404
              ? 'We couldn’t find this menu.'
              : error.message}
        </Alert>
        <Button
          onClick={() => {
            table.reload();
            menu.reload();
          }}
        >
          Try again
        </Button>
      </main>
    );
  }
  if (!menu.data || !cafe || (tableCode && !table.data)) {
    return (
      <p className="px-4 py-16 text-center text-muted-foreground" role="status">
        Loading the menu…
      </p>
    );
  }

  const closed = closedReason(cafe, !!tableCode);
  if (checkingOut && cart.count > 0) {
    return (
      <Checkout
        menu={menu.data}
        cart={cart}
        closed={closed}
        table={tableCode ? { code: tableCode, name: table.data!.table } : null}
        backHref={base}
        reloadMenu={menu.reload}
      />
    );
  }
  return (
    <MenuView
      title={title ?? cafe.name}
      menu={menu.data}
      tableName={table.data?.table ?? null}
      closed={closed}
      cart={cart}
      onCheckout={() => router.push(`${base}?step=checkout`)}
    />
  );
}

function MenuView({
  title,
  menu,
  tableName,
  closed,
  cart,
  onCheckout,
}: {
  title: string;
  menu: PublicMenuDto;
  tableName: string | null;
  closed: string | null;
  cart: ReturnType<typeof useCart>;
  onCheckout: () => void;
}) {
  const [search, setSearch] = useState('');
  const [vegOnly, setVegOnly] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const query = useDeferredValue(search.trim().toLowerCase());
  const categories = useMemo(
    () =>
      menu.categories
        .map((c) => ({
          ...c,
          items: c.items.filter(
            (i) =>
              (!vegOnly || i.dietType === 'VEG') &&
              (!query ||
                [i.name, i.description ?? '', ...i.tags].join(' ').toLowerCase().includes(query)),
          ),
        }))
        .filter((c) => c.items.length > 0),
    [menu, query, vegOnly],
  );
  const open = menu.categories.flatMap((c) => c.items).find((i) => i.id === openId);

  return (
    <main className={cn('mx-auto max-w-3xl px-4', cart.count > 0 ? 'pb-32' : 'pb-12')}>
      <header className="flex items-start justify-between gap-4 pt-8 pb-5">
        <div>
          <h1 className="display text-4xl leading-tight">{title}</h1>
          <p className="mt-1 text-muted-foreground">
            {tableName ? `Ordering for ${tableName}` : `Pickup in ${menu.outlet.city}`}
          </p>
        </div>
        <nav
          aria-label="Website"
          className="flex shrink-0 text-sm font-medium underline underline-offset-4"
        >
          {!tableName && (
            <Link href="/" className="flex min-h-11 items-center px-2">
              Home
            </Link>
          )}
          <Link href="/account" className="flex min-h-11 items-center px-2">
            Account
          </Link>
        </nav>
      </header>

      {closed && (
        <Alert tone="neutral" className="mb-4 text-foreground">
          {closed}
        </Alert>
      )}

      <div className="sticky top-0 z-10 -mx-4 bg-background px-4 pt-3">
        <div className="flex items-center gap-3">
          <Input
            type="search"
            aria-label="Search the menu"
            placeholder="Search the menu"
            className="min-w-0 text-base"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button
            type="button"
            aria-pressed={vegOnly}
            onClick={() => setVegOnly((v) => !v)}
            className={cn(
              'flex h-11 shrink-0 items-center gap-2 rounded-xl border px-3 text-sm',
              vegOnly ? 'border-green-700 bg-green-700/10' : 'border-border',
            )}
          >
            Veg only
          </button>
        </div>
        <nav
          aria-label="Menu sections"
          className="-mx-4 flex overflow-x-auto px-3 py-1 [scrollbar-width:none]"
        >
          {categories.map((c) => (
            <a
              key={c.id}
              href={`#c-${c.id}`}
              className="flex min-h-11 shrink-0 items-center px-3 text-sm font-medium"
            >
              {c.name}
            </a>
          ))}
        </nav>
      </div>

      {categories.length === 0 && (
        <p className="py-16 text-center text-muted-foreground">
          Nothing matches. Try another word{vegOnly && ' or turn off “veg only”'}.
        </p>
      )}
      {categories.map((c) => (
        <section key={c.id} id={`c-${c.id}`} aria-labelledby={`h-${c.id}`} className="scroll-mt-28">
          <h2 id={`h-${c.id}`} className="pt-7 pb-1 text-xl font-semibold">
            {c.name}
          </h2>
          {!c.availableNow && c.schedule && (
            <p className="text-sm text-muted-foreground">Served {c.schedule}</p>
          )}
          <ul className="divide-y divide-border">
            {c.items.map((item) => (
              <MenuRow
                key={item.id}
                item={item}
                canOrder={!closed}
                onOpen={() => setOpenId(item.id)}
              />
            ))}
          </ul>
        </section>
      ))}

      <footer className="pt-10 text-sm text-muted-foreground">
        <p>
          {menu.outlet.pricesIncludeTax ? 'Prices include GST.' : 'GST is added at checkout.'}
          {menu.outlet.fssaiNo && ` FSSAI licence ${menu.outlet.fssaiNo}.`}
        </p>
      </footer>

      {open && (
        <ItemDialog
          key={open.id}
          item={open}
          onClose={() => setOpenId(null)}
          onAdd={closed || !orderable(open) ? undefined : cart.add}
        />
      )}
      {cart.count > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-background p-3">
          <Button
            size="lg"
            className="mx-auto flex w-full max-w-3xl justify-between"
            onClick={onCheckout}
          >
            <span>
              {cart.count} {cart.count === 1 ? 'item' : 'items'}
            </span>
            <span>View order · {formatINR(cart.subtotalPaise)}</span>
          </Button>
        </div>
      )}
    </main>
  );
}

const orderable = (item: PublicMenuItemDto) =>
  !item.soldOut &&
  item.availableNow &&
  (item.variants.length === 0 || item.variants.some((v) => v.isAvailable));

function MenuRow({
  item,
  canOrder,
  onOpen,
}: {
  item: PublicMenuItemDto;
  canOrder: boolean;
  onOpen: () => void;
}) {
  const available = orderable(item);
  const from = item.variants.length
    ? Math.min(...item.variants.map((v) => v.pricePaise))
    : item.pricePaise;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-start gap-4 py-4 text-left focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span
          className={cn(
            'flex min-w-0 flex-1 flex-col gap-1',
            !available && 'text-muted-foreground',
          )}
        >
          <span className="flex items-center gap-2 font-medium">
            <DietMark diet={item.dietType} />
            <span className="min-w-0 break-words">{item.name}</span>
          </span>
          {item.description && (
            <span className="line-clamp-2 text-sm text-muted-foreground">{item.description}</span>
          )}
          <span className="tabular-nums">
            {item.variants.length > 1 && 'from '}
            {formatINR(from)}
          </span>
        </span>
        <span className="flex w-24 shrink-0 flex-col items-stretch gap-2">
          {item.image && (
            // eslint-disable-next-line @next/next/no-img-element -- already resized on upload
            <img
              src={item.image.thumb}
              alt=""
              loading="lazy"
              className={cn('aspect-square rounded-xl object-cover', !available && 'grayscale')}
            />
          )}
          {!available ? (
            <span className="text-center text-sm text-muted-foreground">
              {item.availableNow ? 'Sold out' : (item.schedule ?? 'Not served now')}
            </span>
          ) : (
            canOrder && (
              <span className="grid h-11 place-items-center rounded-xl border border-primary text-sm font-medium text-primary">
                Add
              </span>
            )
          )}
        </span>
      </button>
    </li>
  );
}
