import {
  CreateBucketCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Readable } from 'node:stream';
import { ENV, type Env } from '../../config/env';

export class ObjectTooLargeError extends Error {}

export interface StoredObject {
  body: Readable;
  contentType?: string;
  contentLength?: number;
  etag?: string;
}

/**
 * S3-compatible object storage (AWS S3 / Cloudflare R2 in production, SeaweedFS locally).
 * Browsers upload straight to storage with short-lived signed URLs; the API never proxies uploads.
 */
@Injectable()
export class StorageService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StorageService.name);
  private readonly client?: S3Client;
  /** Signs URLs with the address browsers can reach */
  private readonly signer?: S3Client;
  private readonly bucket?: string;

  constructor(@Inject(ENV) private readonly env: Env) {
    if (!env.S3_BUCKET) return;
    const make = (endpoint: string | undefined) =>
      new S3Client({
        region: env.S3_REGION,
        endpoint,
        forcePathStyle: env.S3_FORCE_PATH_STYLE,
        credentials:
          env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
            ? { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY }
            : undefined,
        // Checksums would be signed into upload URLs for an empty body; size and type are signed instead.
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
    this.bucket = env.S3_BUCKET;
    this.client = make(env.S3_ENDPOINT);
    this.signer = env.S3_PUBLIC_ENDPOINT ? make(env.S3_PUBLIC_ENDPOINT) : this.client;
  }

  get enabled(): boolean {
    return !!this.client;
  }

  async onModuleInit(): Promise<void> {
    if (!this.client || !this.env.S3_AUTO_CREATE_BUCKET) return;
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      try {
        await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
        this.logger.log(`Created bucket ${this.bucket}`);
      } catch (error) {
        this.logger.warn(`Could not create bucket ${this.bucket}: ${String(error)}`);
      }
    }
  }

  onModuleDestroy(): void {
    this.client?.destroy();
    if (this.signer !== this.client) this.signer?.destroy();
  }

  /**
   * A URL that accepts exactly one PUT of `contentType` and exactly `size` bytes to `key`.
   * The signature covers the key, type and size, so the URL can't be reused for anything else.
   */
  async presignUpload(key: string, contentType: string, size: number, expiresIn: number) {
    const { signer, bucket } = this.require();
    const url = await getSignedUrl(
      signer,
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentType: contentType,
        ContentLength: size,
      }),
      { expiresIn, signableHeaders: new Set(['content-type', 'content-length']) },
    );
    return { url, headers: { 'Content-Type': contentType } };
  }

  /** Reads a whole object into memory, refusing anything over `maxBytes`. Null if it doesn't exist. */
  async getBuffer(key: string, maxBytes: number): Promise<Buffer | null> {
    const object = await this.get(key);
    if (!object) return null;
    if (object.contentLength !== undefined && object.contentLength > maxBytes) {
      object.body.destroy();
      throw new ObjectTooLargeError(key);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of object.body) {
      total += (chunk as Buffer).length;
      if (total > maxBytes) {
        object.body.destroy();
        throw new ObjectTooLargeError(key);
      }
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  }

  async get(key: string): Promise<StoredObject | null> {
    const { client, bucket } = this.require();
    try {
      const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      return {
        body: res.Body as Readable,
        contentType: res.ContentType,
        contentLength: res.ContentLength,
        etag: res.ETag,
      };
    } catch (error) {
      if (error instanceof NoSuchKey) return null;
      if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404)
        return null;
      throw error;
    }
  }

  async put(key: string, body: Buffer, contentType: string, cacheControl?: string): Promise<void> {
    const { client, bucket } = this.require();
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: cacheControl,
      }),
    );
  }

  /** Best effort: a leftover file costs a few KB, a failed request must not fail the caller. */
  async deleteQuietly(keys: readonly string[]): Promise<void> {
    if (!this.client || !keys.length) return;
    try {
      await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
        }),
      );
    } catch (error) {
      this.logger.warn(`Could not delete ${keys.join(', ')}: ${String(error)}`);
    }
  }

  private require() {
    if (!this.client || !this.signer || !this.bucket) {
      throw new ServiceUnavailableException('Image storage is not set up');
    }
    return { client: this.client, signer: this.signer, bucket: this.bucket };
  }
}

@Global()
@Module({ providers: [StorageService], exports: [StorageService] })
export class StorageModule {}
