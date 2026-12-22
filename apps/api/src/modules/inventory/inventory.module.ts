import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  ingredientSchema,
  itemRecipeSchema,
  modifierRecipeSchema,
  movementQuerySchema,
  purchaseOrderSchema,
  receiveOrderSchema,
  receiveTransferSchema,
  stockCountSchema,
  stockInSchema,
  stockReportSchema,
  supplierSchema,
  transferSchema,
  updateIngredientSchema,
  wastageSchema,
  type IngredientDto,
  type IngredientInput,
  type ItemRecipeInput,
  type ModifierRecipeInput,
  type MovementQuery,
  type PurchaseOrderDto,
  type PurchaseOrderInput,
  type ReceiveOrderInput,
  type ReceiveTransferInput,
  type RecipeOverviewDto,
  type StockCountDto,
  type StockCountInput,
  type StockInInput,
  type StockLevelDto,
  type StockMovementDto,
  type StockReportDto,
  type StockReportQuery,
  type StockTransferDto,
  type SupplierDto,
  type SupplierInput,
  type TransferInput,
  type UpdateIngredientInput,
  type WastageInput,
} from '@brewops/shared';
import type { z } from 'zod';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { MenuModule } from '../menu/menu.module';
import { RequirePermissions } from '../rbac/access.decorators';
import { InventoryService } from './inventory.service';
import { PurchasingService } from './purchasing.service';
import { StockActionsService } from './stock-actions.service';
import { StockService } from './stock.service';

const zod = <T extends z.ZodType>(schema: T) => new ZodValidationPipe(schema);

/** Ingredients, recipes, suppliers and purchase orders (TASKS P6-01…P6-03, P6-07). */
@ApiTags('inventory')
@Controller('inventory')
export class InventoryController {
  constructor(
    private readonly inventory: InventoryService,
    private readonly purchasing: PurchasingService,
  ) {}

  @RequirePermissions('inventory.view')
  @Get('ingredients')
  ingredients(@Query('archived') archived?: string): Promise<IngredientDto[]> {
    return this.inventory.ingredients(archived === 'true');
  }

  @RequirePermissions('inventory.create')
  @Post('ingredients')
  createIngredient(@Body(zod(ingredientSchema)) body: IngredientInput): Promise<IngredientDto> {
    return this.inventory.createIngredient(body);
  }

  @RequirePermissions('inventory.update')
  @Patch('ingredients/:id')
  updateIngredient(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(updateIngredientSchema)) body: UpdateIngredientInput,
  ): Promise<IngredientDto> {
    return this.inventory.updateIngredient(id, body);
  }

  @RequirePermissions('inventory.update')
  @HttpCode(204)
  @Delete('ingredients/:id')
  archiveIngredient(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.inventory.archiveIngredient(id);
  }

  @RequirePermissions('inventory.update')
  @HttpCode(200)
  @Post('ingredients/:id/restore')
  restoreIngredient(@Param('id', ParseUUIDPipe) id: string): Promise<IngredientDto> {
    return this.inventory.restoreIngredient(id);
  }

  @RequirePermissions('inventory.view')
  @Get('recipes')
  recipes(): Promise<RecipeOverviewDto> {
    return this.inventory.recipes();
  }

  @RequirePermissions('inventory.manage_recipes')
  @Put('recipes/items/:id')
  setItemRecipe(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(itemRecipeSchema)) body: ItemRecipeInput,
  ): Promise<RecipeOverviewDto> {
    return this.inventory.setItemRecipe(id, body);
  }

  @RequirePermissions('inventory.manage_recipes')
  @Put('recipes/modifiers/:id')
  setModifierRecipe(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(modifierRecipeSchema)) body: ModifierRecipeInput,
  ): Promise<RecipeOverviewDto> {
    return this.inventory.setModifierRecipe(id, body);
  }

  @RequirePermissions('inventory.view')
  @Get('suppliers')
  suppliers(): Promise<SupplierDto[]> {
    return this.inventory.suppliers();
  }

  @RequirePermissions('inventory.manage_suppliers')
  @Post('suppliers')
  createSupplier(@Body(zod(supplierSchema)) body: SupplierInput): Promise<SupplierDto> {
    return this.inventory.saveSupplier(null, body);
  }

  @RequirePermissions('inventory.manage_suppliers')
  @Put('suppliers/:id')
  updateSupplier(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(supplierSchema)) body: SupplierInput,
  ): Promise<SupplierDto> {
    return this.inventory.saveSupplier(id, body);
  }

  @RequirePermissions('inventory.manage_suppliers')
  @HttpCode(204)
  @Delete('suppliers/:id')
  archiveSupplier(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.inventory.archiveSupplier(id);
  }

  @RequirePermissions('inventory.purchase_orders')
  @Get('purchase-orders')
  purchaseOrders(): Promise<PurchaseOrderDto[]> {
    return this.purchasing.list();
  }

  @RequirePermissions('inventory.purchase_orders')
  @Get('purchase-orders/:id')
  purchaseOrder(@Param('id', ParseUUIDPipe) id: string): Promise<PurchaseOrderDto> {
    return this.purchasing.get(id);
  }

  @RequirePermissions('inventory.purchase_orders')
  @Post('purchase-orders')
  createPurchaseOrder(
    @Body(zod(purchaseOrderSchema)) body: PurchaseOrderInput,
  ): Promise<PurchaseOrderDto> {
    return this.purchasing.create(body);
  }

  @RequirePermissions('inventory.purchase_orders')
  @Put('purchase-orders/:id')
  updatePurchaseOrder(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(purchaseOrderSchema)) body: PurchaseOrderInput,
  ): Promise<PurchaseOrderDto> {
    return this.purchasing.update(id, body);
  }

  @RequirePermissions('inventory.purchase_orders')
  @HttpCode(200)
  @Post('purchase-orders/:id/send')
  sendPurchaseOrder(@Param('id', ParseUUIDPipe) id: string): Promise<PurchaseOrderDto> {
    return this.purchasing.markSent(id);
  }

  @RequirePermissions('inventory.purchase_orders')
  @HttpCode(200)
  @Post('purchase-orders/:id/receive')
  receivePurchaseOrder(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(receiveOrderSchema)) body: ReceiveOrderInput,
  ): Promise<PurchaseOrderDto> {
    return this.purchasing.receive(id, body);
  }

  @RequirePermissions('inventory.purchase_orders')
  @HttpCode(200)
  @Post('purchase-orders/:id/cancel')
  cancelPurchaseOrder(@Param('id', ParseUUIDPipe) id: string): Promise<PurchaseOrderDto> {
    return this.purchasing.cancel(id);
  }
}

/** Live stock of the current outlet (TASKS P6-08…P6-10). */
@ApiTags('stock')
@Controller('stock')
export class StockController {
  constructor(
    private readonly actions: StockActionsService,
    private readonly purchasing: PurchasingService,
  ) {}

  @RequirePermissions('stock.view_live')
  @Get('levels')
  levels(): Promise<StockLevelDto[]> {
    return this.actions.levels();
  }

  @RequirePermissions('inventory.view')
  @Get('movements')
  movements(@Query(zod(movementQuerySchema)) query: MovementQuery): Promise<StockMovementDto[]> {
    return this.actions.movements(query);
  }

  @RequirePermissions('inventory.purchase_orders')
  @HttpCode(204)
  @Post('purchases')
  stockIn(@Body(zod(stockInSchema)) body: StockInInput): Promise<void> {
    return this.purchasing.stockIn(body);
  }

  @RequirePermissions('inventory.adjust_stock')
  @HttpCode(204)
  @Post('wastage')
  wastage(@Body(zod(wastageSchema)) body: WastageInput): Promise<void> {
    return this.actions.wastage(body);
  }

  @RequirePermissions('inventory.adjust_stock')
  @Get('counts')
  counts(): Promise<StockCountDto[]> {
    return this.actions.counts();
  }

  @RequirePermissions('inventory.adjust_stock')
  @Post('counts')
  count(@Body(zod(stockCountSchema)) body: StockCountInput): Promise<StockCountDto> {
    return this.actions.count(body);
  }

  @RequirePermissions('inventory.adjust_stock')
  @Get('transfers')
  transfers(): Promise<StockTransferDto[]> {
    return this.actions.transfers();
  }

  @RequirePermissions('inventory.adjust_stock')
  @Post('transfers')
  sendTransfer(@Body(zod(transferSchema)) body: TransferInput): Promise<StockTransferDto> {
    return this.actions.sendTransfer(body);
  }

  @RequirePermissions('inventory.adjust_stock')
  @HttpCode(200)
  @Post('transfers/:id/receive')
  receiveTransfer(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(zod(receiveTransferSchema)) body: ReceiveTransferInput,
  ): Promise<StockTransferDto> {
    return this.actions.receiveTransfer(id, body);
  }

  @RequirePermissions('inventory.adjust_stock')
  @HttpCode(200)
  @Post('transfers/:id/cancel')
  cancelTransfer(@Param('id', ParseUUIDPipe) id: string): Promise<StockTransferDto> {
    return this.actions.cancelTransfer(id);
  }

  @RequirePermissions('reports.inventory')
  @Get('report')
  report(@Query(zod(stockReportSchema)) query: StockReportQuery): Promise<StockReportDto> {
    return this.actions.report(query);
  }
}

@Module({
  imports: [MenuModule],
  controllers: [InventoryController, StockController],
  providers: [StockService, InventoryService, PurchasingService, StockActionsService],
  exports: [StockService],
})
export class InventoryModule {}
