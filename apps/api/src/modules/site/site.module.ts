import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Post,
  Put,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  GST_STATES,
  SITE_IMAGE_WIDTHS,
  attachImageSchema,
  openState,
  pickFeatured,
  saveSiteSchema,
  siteContentSchema,
  siteImageKeys,
  uploadRequestSchema,
  type OpeningHours,
  type PublicSiteDto,
  type SaveSiteInput,
  type SiteContent,
  type SiteEditorDto,
  type SiteImage,
  type UploadRequestInput,
  type UploadTicketDto,
} from '@brewops/shared';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { requestContext } from '../../common/context/request-context';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { isUniqueViolation } from '../../common/prisma-errors';
import { ENV, type Env } from '../../config/env';
import { AuditService } from '../audit/audit.service';
import { MenuCacheService } from '../menu/menu-cache.service';
import { MenuModule } from '../menu/menu.module';
import { PublicMenuService } from '../menu/public-menu.service';
import { PrismaService } from '../prisma/prisma.service';
import { Public, RequirePermissions } from '../rbac/access.decorators';
import { StorageService } from '../storage/storage.service';
import { SHARP_OPTIONS, UploadsService } from '../storage/uploads.service';

const PURPOSE = 'site';
const IMAGE_CACHE = 'public, max-age=31536000, immutable';
const CHANGED = 'Someone else just changed the website. Reload the page to see it.';

const filesOf = (key: string) => [
  ...SITE_IMAGE_WIDTHS.map((w) => `${key}-${w}.webp`),
  `${key}-og.jpg`,
];

/** The café's landing website: content, pictures, and what the public pages read (TASKS P7). */
@Injectable()
export class SiteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: MenuCacheService,
    private readonly menu: PublicMenuService,
    private readonly storage: StorageService,
    private readonly uploads: UploadsService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async forEditor(): Promise<SiteEditorDto> {
    const { version, content } = await this.load();
    const slug = requestContext.require().tenantSlug!;
    return {
      version,
      content,
      mediaBase: this.env.MEDIA_PUBLIC_URL ?? null,
      siteUrl: this.env.WEB_URL_TEMPLATE.replace('{sub}', slug).replace(/\/+$/, ''),
    };
  }

  async save({ version, content }: SaveSiteInput): Promise<SiteEditorDto> {
    const { tenantId, userId } = requestContext.require();
    if (siteImageKeys(content).some((key) => !key.startsWith(`site/${tenantId}/`))) {
      throw new BadRequestException('Upload the picture again');
    }
    const before = await this.load();
    if (before.version !== version) throw new ConflictException(CHANGED);
    const data = { content, version: version + 1, updatedById: userId ?? null };
    try {
      await this.prisma.transaction(async (tx) => {
        if (version === 0) {
          await tx.site.create({ data: { tenantId: tenantId!, ...data } });
        } else {
          const { count } = await tx.site.updateMany({ where: { version }, data });
          if (!count) throw new ConflictException(CHANGED);
        }
        await this.audit.record(
          {
            action: 'site.update',
            entity: 'site',
            before: summary(before.content),
            after: summary(content),
          },
          tx,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException(CHANGED);
      throw error;
    }
    await this.cache.invalidate(tenantId!);
    const kept = new Set(siteImageKeys(content));
    const gone = siteImageKeys(before.content).filter((key) => !kept.has(key));
    await this.storage.deleteQuietly(gone.flatMap(filesOf));
    return this.forEditor();
  }

  requestUpload(input: UploadRequestInput): Promise<UploadTicketDto> {
    return this.uploads.request(PURPOSE, input);
  }

  /** Makes the web sizes of an uploaded picture. It appears on the site once the content is saved. */
  async addImage(uploadKey: string): Promise<SiteImage> {
    const key = `site/${requestContext.require().tenantId!}/${randomUUID()}`;
    const made = await this.uploads.use(PURPOSE, uploadKey, async (original) => {
      // rotate(): as the phone held it; metadata such as the GPS position is dropped
      const upright = () => sharp(original, SHARP_OPTIONS).rotate();
      const webp = await Promise.all(
        SITE_IMAGE_WIDTHS.map((width) =>
          upright()
            .resize({ width, withoutEnlargement: true })
            .webp({ quality: 78 })
            .toBuffer({ resolveWithObject: true }),
        ),
      );
      const og = await upright()
        .resize(1200, 630, { fit: 'cover' })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 80, mozjpeg: true })
        .toBuffer();
      return { webp, og };
    });
    await Promise.all([
      ...made.webp.map((file, i) =>
        this.storage.put(
          `${key}-${SITE_IMAGE_WIDTHS[i]}.webp`,
          file.data,
          'image/webp',
          IMAGE_CACHE,
        ),
      ),
      this.storage.put(`${key}-og.jpg`, made.og, 'image/jpeg', IMAGE_CACHE),
    ]);
    const { width, height } = made.webp.at(-1)!.info;
    return { key, width, height, alt: '' };
  }

  async forPublic(at = new Date()): Promise<PublicSiteDto> {
    const ctx = requestContext.require();
    if (ctx.hostKind !== 'tenant' || !ctx.tenantId) throw new NotFoundException('Unknown café');
    const tenantId = ctx.tenantId;
    const [tenant, { content }, outlets, gateway] = await Promise.all([
      this.prisma.db.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { name: true },
      }),
      this.cache.getOrLoad(tenantId, 'site', () => this.load()),
      this.prisma.db.outlet.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }),
      this.prisma.db.tenantPaymentConfig.findFirst({
        where: { isActive: true },
        select: { id: true },
      }),
    ]);
    return {
      name: tenant.name,
      content,
      mediaBase: this.env.MEDIA_PUBLIC_URL ?? null,
      outlets: outlets.map((o) => {
        const street = [o.addressLine1, o.addressLine2].filter(Boolean).join(', ');
        const hours = o.openingHours as OpeningHours;
        return {
          name: o.name,
          slug: o.slug,
          city: o.city,
          street,
          pincode: o.pincode,
          state: GST_STATES[o.stateCode] ?? '',
          address: `${street}, ${o.city} ${o.pincode}`,
          phone: o.phone,
          fssaiNo: o.fssaiNo,
          // Without a payment account the website can only show the menu
          acceptsOnlineOrders: o.acceptsOnlineOrders && !!gateway,
          hours,
          ...openState(hours, at),
        };
      }),
      featured: outlets[0]
        ? pickFeatured(
            await this.menu.forOutlet(outlets[0].id, 'ONLINE', at),
            content.featuredItemIds,
          )
        : [],
      editorOrigin: new URL(this.env.APP_URL_TEMPLATE.replace('{sub}', ctx.tenantSlug!)).origin,
    };
  }

  private async load(): Promise<{ version: number; content: SiteContent }> {
    const row = await this.prisma.db.site.findFirst();
    // Parsed again on reading: content saved before a field existed gets its default
    return { version: row?.version ?? 0, content: siteContentSchema.parse(row?.content ?? {}) };
  }
}

/** For the audit log: policies are long, their length says enough */
const summary = (c: SiteContent) => ({
  ...c,
  policies: Object.fromEntries(
    Object.entries(c.policies).map(([k, v]) => [k, `${v.length} characters`]),
  ),
});

@ApiTags('site')
@Controller()
export class SiteController {
  constructor(private readonly site: SiteService) {}

  /** What the café's public pages show */
  @Public()
  @Get('public/site')
  publicSite(): Promise<PublicSiteDto> {
    return this.site.forPublic();
  }

  @RequirePermissions('settings.view')
  @Get('site')
  get(): Promise<SiteEditorDto> {
    return this.site.forEditor();
  }

  @RequirePermissions('settings.update')
  @Put('site')
  save(@Body(new ZodValidationPipe(saveSiteSchema)) body: SaveSiteInput): Promise<SiteEditorDto> {
    return this.site.save(body);
  }

  @RequirePermissions('settings.update')
  @HttpCode(200)
  @Post('site/image-upload')
  requestUpload(
    @Body(new ZodValidationPipe(uploadRequestSchema)) body: UploadRequestInput,
  ): Promise<UploadTicketDto> {
    return this.site.requestUpload(body);
  }

  @RequirePermissions('settings.update')
  @Post('site/images')
  addImage(
    @Body(new ZodValidationPipe(attachImageSchema)) body: { uploadKey: string },
  ): Promise<SiteImage> {
    return this.site.addImage(body.uploadKey);
  }
}

@Module({ imports: [MenuModule], controllers: [SiteController], providers: [SiteService] })
export class SiteModule {}
