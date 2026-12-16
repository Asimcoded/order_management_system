import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  IMAGE_MAX_BYTES,
  type MenuItemDto,
  type UploadRequestInput,
  type UploadTicketDto,
} from '@brewops/shared';
import type Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { requestContext } from '../../common/context/request-context';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS } from '../redis/redis.module';
import { ObjectTooLargeError, StorageService } from '../storage/storage.service';
import { ItemsService } from './items.service';
import { MenuCacheService } from './menu-cache.service';

/** How long a signed upload URL works */
const UPLOAD_URL_SECONDS = 5 * 60;
/** How long the API remembers an upload it handed out */
const UPLOAD_TICKET_SECONDS = 15 * 60;
const ticketKey = (key: string) => `upload:${key}`;
const IMAGE_CACHE = 'public, max-age=31536000, immutable';

interface UploadTicket {
  tenantId: string;
  menuItemId: string;
  userId: string;
}

export interface ProcessedImage {
  thumb: Buffer;
  large: Buffer;
}

/**
 * Checks the uploaded bytes really are a JPG, PNG or WebP picture (not what the file claims to be)
 * and makes the two WebP sizes. Metadata such as GPS position is dropped. Throws on anything else.
 */
export async function processMenuImage(input: Buffer): Promise<ProcessedImage> {
  const options = { limitInputPixels: 40_000_000, failOn: 'error' as const };
  const { format } = await sharp(input, options).metadata();
  if (format !== 'jpeg' && format !== 'png' && format !== 'webp') {
    throw new Error(`Unsupported image format: ${format ?? 'unknown'}`);
  }
  const [thumb, large] = await Promise.all([
    sharp(input, options)
      .rotate()
      .resize(400, 400, { fit: 'cover' })
      .webp({ quality: 80 })
      .toBuffer(),
    sharp(input, options)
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
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async requestUpload(menuItemId: string, input: UploadRequestInput): Promise<UploadTicketDto> {
    const ctx = requestContext.require();
    await this.findItem(menuItemId);
    const key = `uploads/${ctx.tenantId}/${randomUUID()}`;
    const { url, headers } = await this.storage.presignUpload(
      key,
      input.contentType,
      input.size,
      UPLOAD_URL_SECONDS,
    );
    const ticket: UploadTicket = { tenantId: ctx.tenantId!, menuItemId, userId: ctx.userId! };
    await this.redis.set(ticketKey(key), JSON.stringify(ticket), 'EX', UPLOAD_TICKET_SECONDS);
    return {
      uploadUrl: url,
      key,
      headers,
      expiresAt: new Date(Date.now() + UPLOAD_URL_SECONDS * 1000).toISOString(),
    };
  }

  /** Turns an upload into the item's photo. Each upload can be used once, for the item it was for. */
  async attach(menuItemId: string, uploadKey: string): Promise<MenuItemDto> {
    const ctx = requestContext.require();
    const item = await this.findItem(menuItemId);
    const raw = await this.redis.getdel(ticketKey(uploadKey));
    const ticket = raw ? (JSON.parse(raw) as UploadTicket) : null;
    if (!ticket)
      throw new BadRequestException(
        'This upload has expired or was already used. Choose the picture again.',
      );
    if (ticket.tenantId !== ctx.tenantId || ticket.menuItemId !== menuItemId) {
      throw new BadRequestException('This upload was for a different item');
    }

    let original: Buffer | null;
    try {
      original = await this.storage.getBuffer(uploadKey, IMAGE_MAX_BYTES);
    } catch (error) {
      if (error instanceof ObjectTooLargeError) {
        await this.storage.deleteQuietly([uploadKey]);
        throw new BadRequestException('Pictures can be at most 5 MB');
      }
      throw error;
    }
    if (!original)
      throw new BadRequestException('The picture never arrived. Try uploading it again.');

    let processed: ProcessedImage;
    try {
      processed = await processMenuImage(original);
    } catch {
      await this.storage.deleteQuietly([uploadKey]);
      throw new BadRequestException('That file isn’t a JPG, PNG or WebP picture');
    }

    const imageKey = `menu/${ctx.tenantId}/${menuItemId}/${randomUUID().slice(0, 8)}`;
    await this.storage.put(`${imageKey}-thumb.webp`, processed.thumb, 'image/webp', IMAGE_CACHE);
    await this.storage.put(`${imageKey}-large.webp`, processed.large, 'image/webp', IMAGE_CACHE);
    await this.prisma.db.menuItem.update({ where: { id: menuItemId }, data: { imageKey } });
    await this.storage.deleteQuietly([uploadKey, ...filesOf(item.imageKey)]);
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

const filesOf = (key: string | null) => (key ? [`${key}-thumb.webp`, `${key}-large.webp`] : []);
