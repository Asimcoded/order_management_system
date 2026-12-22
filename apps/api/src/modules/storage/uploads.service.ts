import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { IMAGE_MAX_BYTES, type UploadRequestInput, type UploadTicketDto } from '@brewops/shared';
import type Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { requestContext } from '../../common/context/request-context';
import { REDIS } from '../redis/redis.module';
import { ObjectTooLargeError, StorageService } from './storage.service';

/** How long a signed upload URL works */
const UPLOAD_URL_SECONDS = 5 * 60;
/** How long the API remembers an upload it handed out */
const UPLOAD_TICKET_SECONDS = 15 * 60;
const ticketKey = (key: string) => `upload:${key}`;

interface UploadTicket {
  tenantId: string;
  purpose: string;
}

/** Guards against decompression bombs and broken files */
export const SHARP_OPTIONS = { limitInputPixels: 40_000_000, failOn: 'error' as const };

/** Checks the bytes really are a JPG, PNG or WebP picture, not what the file claims to be. */
export async function requirePicture(input: Buffer): Promise<void> {
  const { format } = await sharp(input, SHARP_OPTIONS).metadata();
  if (format !== 'jpeg' && format !== 'png' && format !== 'webp') {
    throw new Error(`Unsupported image format: ${format ?? 'unknown'}`);
  }
}

/**
 * Pictures from browsers (TASKS P2-03, P7-03). The browser uploads straight to storage with a
 * signed URL that only accepts one file name, type and size; each upload can be used once, by the
 * same café, for the purpose it was asked for.
 */
@Injectable()
export class UploadsService {
  constructor(
    private readonly storage: StorageService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async request(purpose: string, input: UploadRequestInput): Promise<UploadTicketDto> {
    const tenantId = requestContext.require().tenantId!;
    const key = `uploads/${tenantId}/${randomUUID()}`;
    const { url, headers } = await this.storage.presignUpload(
      key,
      input.contentType,
      input.size,
      UPLOAD_URL_SECONDS,
    );
    const ticket: UploadTicket = { tenantId, purpose };
    await this.redis.set(ticketKey(key), JSON.stringify(ticket), 'EX', UPLOAD_TICKET_SECONDS);
    return {
      uploadUrl: url,
      key,
      headers,
      expiresAt: new Date(Date.now() + UPLOAD_URL_SECONDS * 1000).toISOString(),
    };
  }

  /** Hands the uploaded picture to `process`; whatever happens, the raw upload is gone after it. */
  async use<T>(
    purpose: string,
    uploadKey: string,
    process: (original: Buffer) => Promise<T>,
  ): Promise<T> {
    const raw = await this.redis.getdel(ticketKey(uploadKey));
    const ticket = raw ? (JSON.parse(raw) as UploadTicket) : null;
    if (!ticket) {
      throw new BadRequestException(
        'This upload has expired or was already used. Choose the picture again.',
      );
    }
    if (ticket.tenantId !== requestContext.require().tenantId || ticket.purpose !== purpose) {
      throw new BadRequestException('This upload was for something else');
    }
    try {
      const original = await this.storage.getBuffer(uploadKey, IMAGE_MAX_BYTES);
      if (!original) {
        throw new BadRequestException('The picture never arrived. Try uploading it again.');
      }
      try {
        await requirePicture(original);
        return await process(original);
      } catch {
        throw new BadRequestException('That file isn’t a JPG, PNG or WebP picture');
      }
    } catch (error) {
      if (error instanceof ObjectTooLargeError) {
        throw new BadRequestException('Pictures can be at most 5 MB');
      }
      throw error;
    } finally {
      await this.storage.deleteQuietly([uploadKey]);
    }
  }
}
