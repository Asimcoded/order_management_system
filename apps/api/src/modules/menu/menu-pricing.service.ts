import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import {
  covers,
  portion,
  stockOut,
  usageOf,
  type CartLineInput,
  type MenuChannel,
  type PricedLineDto,
} from '@brewops/shared';
import { PrismaService } from '../prisma/prisma.service';
import { ignoresStock, isOpenNow, isSoldOut, outletPrice, scheduleText } from './menu-rules';
import { StockAvailabilityService } from './stock-availability.service';

const WHERE_SOLD: Record<MenuChannel, string> = {
  POS: 'at the counter',
  ONLINE: 'online',
  TABLE: 'at the table',
};

/**
 * Checks what someone wants to order against the live menu and prices it (TC-MENU-02, 05, 06, 08).
 * 400 = the request itself is wrong (missing size, too many options); 409 = the menu says no right
 * now (sold out, outside its hours, archived). Orders (Phase 3) snapshot these lines.
 */
@Injectable()
export class MenuPricingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stock: StockAvailabilityService,
  ) {}

  /**
   * `alreadySold`: for bills a POS made while offline — the sale has happened, so sold-out,
   * hours, channel and archive are not checked again (sizes and add-on rules still are).
   */
  async price(
    input: { outletId: string; channel: MenuChannel; lines: CartLineInput[] },
    at = new Date(),
    options: { alreadySold?: boolean } = {},
  ): Promise<PricedLineDto[]> {
    const db = this.prisma.db;
    const live = !options.alreadySold;
    const outlet = await db.outlet.findFirst({
      where: { id: input.outletId, ...(live ? { isActive: true } : {}) },
    });
    if (!outlet) throw new BadRequestException('Unknown outlet');

    const items = await db.menuItem.findMany({
      where: { id: { in: [...new Set(input.lines.map((l) => l.menuItemId))] } },
      include: {
        category: true,
        taxClass: true,
        variants: { where: { archivedAt: null } },
        modifierGroups: {
          orderBy: { sortOrder: 'asc' },
          include: {
            modifierGroup: {
              include: {
                modifiers: { where: { archivedAt: null }, orderBy: { sortOrder: 'asc' } },
              },
            },
          },
        },
        overrides: { where: { outletId: outlet.id } },
      },
    });
    const byId = new Map(items.map((i) => [i.id, i]));
    const stock = live ? await this.stock.forOutlet(outlet.id) : null;

    const priced = input.lines.map((line) => {
      const item = byId.get(line.menuItemId);
      if (!item) throw new BadRequestException('Unknown menu item');
      if (live && (item.archivedAt || item.category.archivedAt || !item.category.isActive)) {
        throw new ConflictException(`${item.name} is no longer on the menu`);
      }
      if (live && !item.channels.includes(input.channel)) {
        throw new ConflictException(`${item.name} isn’t sold ${WHERE_SOLD[input.channel]}`);
      }
      if (live && isSoldOut(item, outlet.id))
        throw new ConflictException(`${item.name} is sold out`);
      for (const window of live ? [item.category, item] : []) {
        if (!isOpenNow(window, at)) {
          throw new ConflictException(
            `${item.name} is only available ${scheduleText(window)} (IST)`,
          );
        }
      }

      let variant: (typeof item.variants)[number] | undefined;
      if (item.variants.length) {
        if (!line.variantId) throw new BadRequestException(`Choose a size for ${item.name}`);
        variant = item.variants.find((v) => v.id === line.variantId);
        if (!variant) throw new BadRequestException(`That size isn’t available for ${item.name}`);
        if (live && !variant.isAvailable)
          throw new ConflictException(`${item.name} (${variant.name}) is sold out`);
      } else if (line.variantId) {
        throw new BadRequestException(`${item.name} doesn’t come in sizes`);
      }

      const groups = item.modifierGroups
        .map((link) => link.modifierGroup)
        .filter((g) => !g.archivedAt);
      const chosen = new Set(line.modifierIds);
      const modifiers: PricedLineDto['modifiers'] = [];
      let matched = 0;
      for (const group of groups) {
        const picked = group.modifiers.filter((m) => chosen.has(m.id));
        matched += picked.length;
        if (picked.length < group.minSelect) {
          throw new BadRequestException(`Choose at least ${group.minSelect} from ${group.name}`);
        }
        if (picked.length > group.maxSelect) {
          throw new BadRequestException(`Choose at most ${group.maxSelect} from ${group.name}`);
        }
        for (const m of picked) {
          if (live && !m.isAvailable) throw new ConflictException(`${m.name} is sold out`);
          modifiers.push({ id: m.id, name: m.name, pricePaise: m.pricePaise });
        }
      }
      if (matched !== chosen.size)
        throw new BadRequestException(`That option isn’t available for ${item.name}`);

      // Can one portion be made with what is on hand? A manager's "available" wins.
      if (stock && !ignoresStock(item, outlet.id)) {
        const out = stockOut(stock.book, stock.onHand, item.id);
        if (out.item) throw new ConflictException(`${item.name} is sold out`);
        if (variant && out.variants.includes(variant.id)) {
          throw new ConflictException(`${item.name} (${variant.name}) is sold out`);
        }
        const uses = portion(stock.book, {
          menuItemId: item.id,
          variantId: variant?.id,
          modifierIds: modifiers.map((m) => m.id),
        });
        if (!covers(stock.onHand, uses)) {
          throw new ConflictException(`${item.name} can’t be made with those options right now`);
        }
      }

      const unitPricePaise =
        outletPrice(item, outlet.id) +
        (variant?.priceDeltaPaise ?? 0) +
        modifiers.reduce((sum, m) => sum + m.pricePaise, 0);
      return {
        menuItemId: item.id,
        variantId: variant?.id ?? null,
        name: variant ? `${item.name} (${variant.name})` : item.name,
        modifiers,
        quantity: line.quantity,
        unitPricePaise,
        lineTotalPaise: unitPricePaise * line.quantity,
        taxRateBp: item.taxClass.rateBp,
        sacHsnCode: item.taxClass.sacHsnCode,
        pricesIncludeTax: outlet.pricesIncludeTax,
      };
    });

    // Customers order without seeing the shelf (and pay first), so their whole order must fit.
    // The cashier can see it: the counter is only held back when not one portion can be made.
    if (stock && input.channel !== 'POS') {
      const counted = input.lines.filter((l) => !ignoresStock(byId.get(l.menuItemId)!, outlet.id));
      const uses = usageOf(stock.book, counted);
      if (!covers(stock.onHand, uses)) {
        const short = counted.find((l) =>
          [...portion(stock.book, l).keys()].some(
            (id) => (stock.onHand.get(id) ?? Infinity) < uses.get(id)!,
          ),
        )!;
        throw new ConflictException(
          `We don’t have enough left for this many ${byId.get(short.menuItemId)!.name}. Please order fewer.`,
        );
      }
    }
    return priced;
  }
}
