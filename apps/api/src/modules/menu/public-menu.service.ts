import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  openState,
  stockOut,
  type MenuChannel,
  type OpeningHours,
  type PublicMenuDto,
} from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { MenuCacheService } from './menu-cache.service';
import {
  ignoresStock,
  imageUrls,
  isOpenNow,
  isSoldOut,
  outletPrice,
  scheduleText,
} from './menu-rules';
import { StockAvailabilityService } from './stock-availability.service';

/** Everything on the live menu, for every outlet. Cached as plain JSON (no Dates). */
interface MenuSnapshot {
  categories: {
    id: string;
    name: string;
    description: string | null;
    availableDays: string[];
    availableFrom: string | null;
    availableTo: string | null;
    items: {
      id: string;
      name: string;
      description: string | null;
      imageKey: string | null;
      pricePaise: number;
      dietType: 'VEG' | 'EGG' | 'NON_VEG';
      tags: string[];
      allergens: string[];
      channels: MenuChannel[];
      isAvailable: boolean;
      availableDays: string[];
      availableFrom: string | null;
      availableTo: string | null;
      variants: { id: string; name: string; priceDeltaPaise: number; isAvailable: boolean }[];
      modifierGroups: {
        id: string;
        name: string;
        minSelect: number;
        maxSelect: number;
        modifiers: { id: string; name: string; pricePaise: number; isAvailable: boolean }[];
      }[];
      overrides: {
        outletId: string;
        pricePaise: number | null;
        isAvailable: boolean | null;
        ignoreStock: boolean;
      }[];
    }[];
  }[];
}

/**
 * The menu customers see (TASKS P2-05): no cost, tax class or other internal fields (TC-MENU-07).
 * Cached per café; sold-out and time windows are worked out on every request.
 */
@Injectable()
export class PublicMenuService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: MenuCacheService,
    private readonly stock: StockAvailabilityService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Menu of an outlet of the café on this host, by outlet slug */
  async forHost(outletSlug: string, channel: MenuChannel, at = new Date()): Promise<PublicMenuDto> {
    const ctx = requestContext.require();
    if (ctx.hostKind !== 'tenant' || !ctx.tenantId) throw new NotFoundException('Unknown café');
    const outlet = await this.prisma.db.outlet.findFirst({
      where: { slug: outletSlug, isActive: true },
    });
    if (!outlet) throw new NotFoundException('Outlet not found');
    return this.build(ctx.tenantId, outlet, channel, at);
  }

  /** Same view for staff (dashboard preview, POS), by outlet id */
  async forOutlet(outletId: string, channel: MenuChannel, at = new Date()): Promise<PublicMenuDto> {
    const ctx = requestContext.require();
    const outlet = await this.prisma.db.outlet.findFirst({
      where: { id: outletId, isActive: true },
    });
    if (!outlet) throw new NotFoundException('Outlet not found');
    return this.build(ctx.tenantId!, outlet, channel, at);
  }

  private async build(
    tenantId: string,
    outlet: {
      id: string;
      name: string;
      slug: string;
      city: string;
      pricesIncludeTax: boolean;
      fssaiNo: string | null;
      acceptsOnlineOrders: boolean;
      acceptsTableOrders: boolean;
      openingHours: unknown;
    },
    channel: MenuChannel,
    at: Date,
  ): Promise<PublicMenuDto> {
    const [snapshot, gateway, stock] = await Promise.all([
      this.cache.getOrLoad(tenantId, 'snapshot', () => this.load()),
      this.prisma.db.tenantPaymentConfig.findFirst({
        where: { isActive: true },
        select: { id: true },
      }),
      this.stock.forOutlet(outlet.id),
    ]);
    const categories = snapshot.categories
      .map((c) => {
        const categoryOpen = isOpenNow(c, at);
        const items = c.items
          .filter((i) => i.channels.includes(channel))
          .map((i) => {
            const price = outletPrice(i, outlet.id);
            const out = ignoresStock(i, outlet.id)
              ? { item: false, variants: [], modifiers: [] }
              : stockOut(stock.book, stock.onHand, i.id);
            return {
              id: i.id,
              name: i.name,
              description: i.description,
              image: imageUrls(i.imageKey, this.env.MEDIA_PUBLIC_URL),
              dietType: i.dietType,
              tags: i.tags,
              allergens: i.allergens,
              pricePaise: price,
              variants: i.variants.map((v) => ({
                id: v.id,
                name: v.name,
                pricePaise: price + v.priceDeltaPaise,
                isAvailable: v.isAvailable && !out.variants.includes(v.id),
              })),
              modifierGroups: i.modifierGroups.map((g) => ({
                ...g,
                modifiers: g.modifiers.map((m) => ({
                  ...m,
                  isAvailable: m.isAvailable && !out.modifiers.includes(m.id),
                })),
              })),
              soldOut: isSoldOut(i, outlet.id) || out.item,
              availableNow: categoryOpen && isOpenNow(i, at),
              schedule: scheduleText(i),
            };
          });
        return {
          id: c.id,
          name: c.name,
          description: c.description,
          availableNow: categoryOpen,
          schedule: scheduleText(c),
          items,
        };
      })
      .filter((c) => c.items.length > 0);

    return {
      outlet: {
        name: outlet.name,
        slug: outlet.slug,
        city: outlet.city,
        pricesIncludeTax: outlet.pricesIncludeTax,
        fssaiNo: outlet.fssaiNo,
        acceptsOnlineOrders: outlet.acceptsOnlineOrders,
        acceptsTableOrders: outlet.acceptsTableOrders,
        onlinePayments: !!gateway,
        ...openState(outlet.openingHours as OpeningHours, at),
      },
      channel,
      categories,
      generatedAt: at.toISOString(),
    };
  }

  private async load(): Promise<MenuSnapshot> {
    const live = { archivedAt: null };
    const categories = await this.prisma.db.category.findMany({
      where: { ...live, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      include: {
        items: {
          where: live,
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          include: {
            variants: { where: live, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
            overrides: true,
            modifierGroups: {
              orderBy: { sortOrder: 'asc' },
              include: {
                modifierGroup: {
                  include: {
                    modifiers: { where: live, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
                  },
                },
              },
            },
          },
        },
      },
    });
    return {
      categories: categories.map((c) => ({
        id: c.id,
        name: c.name,
        description: c.description,
        availableDays: c.availableDays,
        availableFrom: c.availableFrom,
        availableTo: c.availableTo,
        items: c.items.map((i) => ({
          id: i.id,
          name: i.name,
          description: i.description,
          imageKey: i.imageKey,
          pricePaise: i.pricePaise,
          dietType: i.dietType,
          tags: i.tags,
          allergens: i.allergens,
          channels: i.channels,
          isAvailable: i.isAvailable,
          availableDays: i.availableDays,
          availableFrom: i.availableFrom,
          availableTo: i.availableTo,
          variants: i.variants.map((v) => ({
            id: v.id,
            name: v.name,
            priceDeltaPaise: v.priceDeltaPaise,
            isAvailable: v.isAvailable,
          })),
          modifierGroups: i.modifierGroups
            .map((link) => link.modifierGroup)
            .filter((g) => !g.archivedAt)
            .map((g) => ({
              id: g.id,
              name: g.name,
              minSelect: g.minSelect,
              maxSelect: g.maxSelect,
              modifiers: g.modifiers.map((m) => ({
                id: m.id,
                name: m.name,
                pricePaise: m.pricePaise,
                isAvailable: m.isAvailable,
              })),
            })),
          overrides: i.overrides.map((o) => ({
            outletId: o.outletId,
            pricePaise: o.pricePaise,
            isAvailable: o.isAvailable,
            ignoreStock: o.ignoreStock,
          })),
        })),
      })),
    };
  }
}
