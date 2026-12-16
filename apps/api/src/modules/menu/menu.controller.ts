import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  MENU_CHANNELS,
  attachImageSchema,
  availabilitySchema,
  bulkAvailabilitySchema,
  categorySchema,
  menuItemSchema,
  modifierGroupSchema,
  outletOverrideSchema,
  quoteSchema,
  reorderSchema,
  taxClassSchema,
  updateCategorySchema,
  updateMenuItemSchema,
  updateTaxClassSchema,
  uploadRequestSchema,
  type AvailabilityInput,
  type CategoryDto,
  type CategoryInput,
  type MenuChannel,
  type MenuItemDto,
  type MenuItemInput,
  type ModifierGroupDto,
  type ModifierGroupInput,
  type OutletOverrideInput,
  type PricedLineDto,
  type PublicMenuDto,
  type TaxClassDto,
  type TaxClassInput,
  type UpdateCategoryInput,
  type UpdateMenuItemInput,
  type UpdateTaxClassInput,
  type UploadRequestInput,
  type UploadTicketDto,
} from '@brewops/shared';
import { z } from 'zod';
import { requestContext } from '../../common/context/request-context';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { RequirePermissions } from '../rbac/access.decorators';
import { CategoriesService } from './categories.service';
import { ItemsService } from './items.service';
import { MenuImagesService } from './menu-images.service';
import { MenuPricingService } from './menu-pricing.service';
import { ModifierGroupsService } from './modifier-groups.service';
import { PublicMenuService } from './public-menu.service';
import { TaxClassesService } from './tax-classes.service';

const zod = <T extends z.ZodType>(schema: T) => new ZodValidationPipe(schema);
const optionalUuid = z.uuid().optional();
const channelSchema = z.enum(MENU_CHANNELS).default('POS');

/** Menu management (TASKS P2-02…P2-04, P2-06). */
@ApiTags('menu')
@Controller('menu')
export class MenuController {
  constructor(
    private readonly categories: CategoriesService,
    private readonly items: ItemsService,
    private readonly groups: ModifierGroupsService,
    private readonly taxes: TaxClassesService,
    private readonly images: MenuImagesService,
    private readonly pricing: MenuPricingService,
    private readonly publicMenu: PublicMenuService,
    private readonly prisma: PrismaService,
  ) {}

  // --- Categories ---

  @RequirePermissions('menu.view')
  @Get('categories')
  listCategories(@Query('archived') archived?: string): Promise<CategoryDto[]> {
    return this.categories.list(archived === 'true');
  }

  @RequirePermissions('menu.create')
  @Post('categories')
  createCategory(@Body(zod(categorySchema)) body: CategoryInput): Promise<CategoryDto> {
    return this.categories.create(body);
  }

  @RequirePermissions('menu.update')
  @Put('categories/order')
  reorderCategories(@Body(zod(reorderSchema)) body: { ids: string[] }): Promise<CategoryDto[]> {
    return this.categories.reorder(body.ids);
  }

  @RequirePermissions('menu.update')
  @Patch('categories/:id')
  updateCategory(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(updateCategorySchema)) body: UpdateCategoryInput,
  ): Promise<CategoryDto> {
    return this.categories.update(id, body);
  }

  @RequirePermissions('menu.delete')
  @Delete('categories/:id')
  @HttpCode(204)
  archiveCategory(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.categories.archive(id);
  }

  @RequirePermissions('menu.delete')
  @Post('categories/:id/restore')
  restoreCategory(@Param('id', ParseUUIDPipe) id: string): Promise<CategoryDto> {
    return this.categories.restore(id);
  }

  @RequirePermissions('menu.update')
  @Put('categories/:id/items/order')
  reorderItems(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(reorderSchema)) body: { ids: string[] },
  ): Promise<MenuItemDto[]> {
    return this.items.reorder(id, body.ids);
  }

  // --- Items ---

  @RequirePermissions('menu.view')
  @Get('items')
  listItems(
    @Query('categoryId', zod(optionalUuid)) categoryId?: string,
    @Query('archived') archived?: string,
  ): Promise<MenuItemDto[]> {
    return this.items.list({ categoryId, archived: archived === 'true' });
  }

  @RequirePermissions('menu.view')
  @Get('items/:id')
  getItem(@Param('id', ParseUUIDPipe) id: string): Promise<MenuItemDto> {
    return this.items.get(id);
  }

  @RequirePermissions('menu.create')
  @Post('items')
  createItem(@Body(zod(menuItemSchema)) body: MenuItemInput): Promise<MenuItemDto> {
    return this.items.create(body);
  }

  /** Sold out / back on for many items at once */
  @RequirePermissions('menu.toggle_availability')
  @Post('items/availability')
  @HttpCode(200)
  bulkAvailability(
    @Body(zod(bulkAvailabilitySchema)) body: AvailabilityInput & { itemIds: string[] },
  ): Promise<MenuItemDto[]> {
    const { itemIds, ...input } = body;
    return this.items.setAvailability(itemIds, input);
  }

  /** Prices also need “Manage pricing” (checked when they change) */
  @RequirePermissions('menu.update')
  @Patch('items/:id')
  updateItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(updateMenuItemSchema)) body: UpdateMenuItemInput,
  ): Promise<MenuItemDto> {
    return this.items.update(id, body);
  }

  /** Archives (never deletes) — see ItemsService.archive */
  @RequirePermissions('menu.delete')
  @Delete('items/:id')
  @HttpCode(204)
  archiveItem(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.items.archive(id);
  }

  @RequirePermissions('menu.delete')
  @Post('items/:id/restore')
  restoreItem(@Param('id', ParseUUIDPipe) id: string): Promise<MenuItemDto> {
    return this.items.restore(id);
  }

  @RequirePermissions('menu.toggle_availability')
  @Put('items/:id/availability')
  async setAvailability(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(availabilitySchema)) body: AvailabilityInput,
  ): Promise<MenuItemDto> {
    const [item] = await this.items.setAvailability([id], body);
    return item!;
  }

  @RequirePermissions('menu.manage_pricing')
  @Put('items/:id/outlets/:outletId')
  setOutletOverride(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('outletId', ParseUUIDPipe) outletId: string,
    @Body(zod(outletOverrideSchema)) body: OutletOverrideInput,
  ): Promise<MenuItemDto> {
    return this.items.setOverride(id, outletId, body);
  }

  /** Step 1 of a photo: a signed URL the browser uploads the file to */
  @RequirePermissions('menu.update')
  @Post('items/:id/image-upload')
  requestImageUpload(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(uploadRequestSchema)) body: UploadRequestInput,
  ): Promise<UploadTicketDto> {
    return this.images.requestUpload(id, body);
  }

  /** Step 2: check the uploaded file and make it the item's photo */
  @RequirePermissions('menu.update')
  @Put('items/:id/image')
  attachImage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(attachImageSchema)) body: { uploadKey: string },
  ): Promise<MenuItemDto> {
    return this.images.attach(id, body.uploadKey);
  }

  @RequirePermissions('menu.update')
  @Delete('items/:id/image')
  removeImage(@Param('id', ParseUUIDPipe) id: string): Promise<MenuItemDto> {
    return this.images.remove(id);
  }

  // --- Add-on groups ---

  @RequirePermissions('menu.view')
  @Get('modifier-groups')
  listGroups(): Promise<ModifierGroupDto[]> {
    return this.groups.list();
  }

  @RequirePermissions('menu.create')
  @Post('modifier-groups')
  createGroup(@Body(zod(modifierGroupSchema)) body: ModifierGroupInput): Promise<ModifierGroupDto> {
    return this.groups.create(body);
  }

  @RequirePermissions('menu.update')
  @Put('modifier-groups/:id')
  updateGroup(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(modifierGroupSchema)) body: ModifierGroupInput,
  ): Promise<ModifierGroupDto> {
    return this.groups.update(id, body);
  }

  @RequirePermissions('menu.delete')
  @Delete('modifier-groups/:id')
  @HttpCode(204)
  archiveGroup(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.groups.archive(id);
  }

  // --- Tax classes ---

  @RequirePermissions('menu.view')
  @Get('tax-classes')
  listTaxClasses(): Promise<TaxClassDto[]> {
    return this.taxes.list();
  }

  @RequirePermissions('menu.manage_pricing')
  @Post('tax-classes')
  createTaxClass(@Body(zod(taxClassSchema)) body: TaxClassInput): Promise<TaxClassDto> {
    return this.taxes.create(body);
  }

  @RequirePermissions('menu.manage_pricing')
  @Patch('tax-classes/:id')
  updateTaxClass(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(updateTaxClassSchema)) body: UpdateTaxClassInput,
  ): Promise<TaxClassDto> {
    return this.taxes.update(id, body);
  }

  // --- Live view ---

  /** Checks and prices order lines against the live menu (used by the POS and online ordering) */
  @RequirePermissions('menu.view')
  @Post('quote')
  @HttpCode(200)
  async quote(@Body(zod(quoteSchema)) body: z.infer<typeof quoteSchema>): Promise<PricedLineDto[]> {
    return this.pricing.price({ ...body, outletId: await this.outletFor(body.outletId) });
  }

  /** The menu as customers (or the POS) see it at an outlet right now */
  @RequirePermissions('menu.view')
  @Get('preview')
  async preview(
    @Query('outletId', zod(optionalUuid)) outletId?: string,
    @Query('channel', zod(channelSchema)) channel: MenuChannel = 'POS',
  ): Promise<PublicMenuDto> {
    return this.publicMenu.forOutlet(await this.outletFor(outletId), channel);
  }

  /** The requested outlet, else the one being worked in, else the café's only outlet. */
  private async outletFor(requested?: string): Promise<string> {
    const ctx = requestContext.require();
    if (ctx.lockedOutletId) return ctx.lockedOutletId;
    if (requested) return requested;
    if (ctx.outletId) return ctx.outletId;
    const outlets = await this.prisma.db.outlet.findMany({ where: { isActive: true }, take: 2 });
    if (outlets.length !== 1) throw new BadRequestException('Choose an outlet');
    return outlets[0]!.id;
  }
}
