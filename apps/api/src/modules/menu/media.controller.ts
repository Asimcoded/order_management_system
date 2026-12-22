import { Controller, Get, NotFoundException, Param, Res, StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../rbac/access.decorators';
import { StorageService } from '../storage/storage.service';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** Only processed pictures can be read; uploads waiting to be checked never can. */
const PICTURES = [
  new RegExp(`^menu/${UUID}/${UUID}/[0-9a-f]{8}-(thumb|large)\\.webp$`),
  new RegExp(`^site/${UUID}/${UUID}-(480|960|1920)\\.webp$`),
  new RegExp(`^site/${UUID}/${UUID}-og\\.jpg$`),
];

/** Serves menu and website pictures when no CDN is configured (MEDIA_PUBLIC_URL empty). */
@ApiTags('media')
@Controller('media')
export class MediaController {
  constructor(private readonly storage: StorageService) {}

  @Public()
  @Get('*key')
  async get(
    @Param('key') key: string | string[],
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const path = Array.isArray(key) ? key.join('/') : key;
    if (!PICTURES.some((p) => p.test(path)) || !this.storage.enabled) throw new NotFoundException();
    const object = await this.storage.get(path);
    if (!object) throw new NotFoundException();
    // File names change whenever a photo changes, so they can be cached for good.
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return new StreamableFile(object.body, {
      type: path.endsWith('.jpg') ? 'image/jpeg' : 'image/webp',
      length: object.contentLength,
    });
  }
}
