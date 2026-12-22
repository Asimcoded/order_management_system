import { Injectable, NotFoundException } from '@nestjs/common';
import type { MenuItemDto, UploadRequestInput, UploadTicketDto } from '@brewops/shared';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { requestContext } from '../../common/context/request-context';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { SHARP_OPTIONS, UploadsService } from '../storage/uploads.service';
import { ItemsService } from './items.service';
import { MenuCacheService } from './menu-cache.service';

const IMAGE_CACHE = 'public, max-age=31536000, immutable';

export interface ProcessedImage {
  thumb: Buffer;
  large: Buffer;
}

/** The two WebP sizes. Metadata such as the GPS position is dropped. */
export async function processMenuImage(input: Buffer): Promise<ProcessedImage> {
  const [thumb, large] = await Promise.all([
    sharp(input, SHARP_OPTIONS)
      .rotate()
      .resize(400, 400, { fit: 'cover' })
      .webp({ quality: 80 })
      .toBuffer(),
    sharp(input, SHARP_OPTIONS)
      .rotate()
      .resize(1200, 1200, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer(),
  ]);
  return { thumb, large };
}

/**
 * Item photos (TASKS P2-03): the browser uploads straight to storage with a signed URL that only
 * accepts that one file name, type and size; the API then checks the picture and makes WebP sizes.
 */
@Injectable()
export class MenuImagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly items: ItemsService,
    private readonly audit: AuditService,
    private readonly cache: MenuCacheService,
    private readonly uploads: UploadsService,
  ) {}

  async requestUpload(menuItemId: string, input: UploadRequestInput): Promise<UploadTicketDto> {
    await this.findItem(menuItemId);
    return this.uploads.request(purpose(menuItemId), input);
  }

  /** Turns an upload into the item's photo. Each upload can be used once, for the item it was for. */
  async attach(menuItemId: string, uploadKey: string): Promise<MenuItemDto> {
    const ctx = requestContext.require();
    const item = await this.findItem(menuItemId);
    const processed = await this.uploads.use(purpose(menuItemId), uploadKey, processMenuImage);

    const imageKey = `menu/${ctx.tenantId}/${menuItemId}/${randomUUID().slice(0, 8)}`;
    await this.storage.put(`${imageKey}-thumb.webp`, processed.thumb, 'image/webp', IMAGE_CACHE);
    await this.storage.put(`${imageKey}-large.webp`, processed.large, 'image/webp', IMAGE_CACHE);
    await this.prisma.db.menuItem.update({ where: { id: menuItemId }, data: { imageKey } });
    await this.storage.deleteQuietly(filesOf(item.imageKey));
    await this.audit.record({
      action: 'menu.item.image',
      entity: 'menu_item',
      entityId: menuItemId,
      before: { imageKey: item.imageKey },
      after: { imageKey },
    });
    await this.cache.invalidate(ctx.tenantId!);
    return this.items.get(menuItemId);
  }

  async remove(menuItemId: string): Promise<MenuItemDto> {
    const item = await this.findItem(menuItemId);
    if (item.imageKey) {
      await this.prisma.db.menuItem.update({ where: { id: menuItemId }, data: { imageKey: null } });
      await this.storage.deleteQuietly(filesOf(item.imageKey));
      await this.audit.record({
        action: 'menu.item.image_removed',
        entity: 'menu_item',
        entityId: menuItemId,
        before: { imageKey: item.imageKey },
      });
      await this.cache.invalidate(requestContext.require().tenantId!);
    }
    return this.items.get(menuItemId);
  }

  private async findItem(id: string) {
    const item = await this.prisma.db.menuItem.findFirst({ where: { id, archivedAt: null } });
    if (!item) throw new NotFoundException('Menu item not found');
    return item;
  }
}

const purpose = (menuItemId: string) => `menu-item:${menuItemId}`;
const filesOf = (key: string | null) => (key ? [`${key}-thumb.webp`, `${key}-large.webp`] : []);
