import { Module } from '@nestjs/common';
import { CategoriesService } from './categories.service';
import { ItemsService } from './items.service';
import { MediaController } from './media.controller';
import { MenuCacheService } from './menu-cache.service';
import { MenuController } from './menu.controller';
import { MenuImagesService } from './menu-images.service';
import { MenuPricingService } from './menu-pricing.service';
import { ModifierGroupsService } from './modifier-groups.service';
import { PublicMenuController } from './public-menu.controller';
import { PublicMenuService } from './public-menu.service';
import { StockAvailabilityService } from './stock-availability.service';
import { TaxClassesService } from './tax-classes.service';

@Module({
  controllers: [MenuController, PublicMenuController, MediaController],
  providers: [
    MenuCacheService,
    StockAvailabilityService,
    CategoriesService,
    ItemsService,
    ModifierGroupsService,
    TaxClassesService,
    MenuImagesService,
    MenuPricingService,
    PublicMenuService,
  ],
  exports: [MenuPricingService, PublicMenuService, MenuCacheService, StockAvailabilityService],
})
export class MenuModule {}
