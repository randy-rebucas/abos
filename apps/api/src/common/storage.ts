import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AppConfig } from '../config.js';
import { AppError } from './errors.js';
import { CONFIG } from './tokens.js';

/** How long a signed image link stays valid. */
const SIGNED_URL_SECONDS = 15 * 60;

/**
 * Tenant-scoped object storage (spec §6). Every key starts with `tenants/{tenantId}/`, and the
 * database row that indexes a file enforces the same prefix. Files are private: browsers get
 * short-lived signed links, never a public bucket.
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger('Storage');
  private readonly client: S3Client | null;
  private readonly signer: S3Client | null;
  private bucketReady: Promise<void> | null = null;

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {
    const { S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION } = config;
    if (!S3_ENDPOINT || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) {
      this.client = this.signer = null;
      return;
    }
    const make = (endpoint: string) =>
      new S3Client({
        endpoint,
        region: S3_REGION,
        forcePathStyle: true,
        credentials: { accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY },
        // S3-compatible servers do not all accept the SDK's default extra checksums.
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
    this.client = make(S3_ENDPOINT);
    this.signer = config.S3_PUBLIC_ENDPOINT ? make(config.S3_PUBLIC_ENDPOINT) : this.client;
  }

  get configured(): boolean {
    return this.client !== null;
  }

  static tenantKey(tenantId: string, ...parts: string[]): string {
    return ['tenants', tenantId, ...parts].join('/');
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    const client = this.require();
    await this.ensureBucket(client);
    await client.send(
      new PutObjectCommand({ Bucket: this.config.S3_BUCKET, Key: key, Body: body, ContentType: contentType }),
    );
  }

  /** The object's bytes, or null when it does not exist. */
  async get(key: string): Promise<Buffer | null> {
    const client = this.require();
    try {
      const out = await client.send(new GetObjectCommand({ Bucket: this.config.S3_BUCKET, Key: key }));
      return out.Body ? Buffer.from(await out.Body.transformToByteArray()) : null;
    } catch (e) {
      if ((e as { name?: string }).name === 'NoSuchKey') return null;
      throw e;
    }
  }

  /** Best effort: a leftover file is harmless, a failed request after commit is not worth an error. */
  async remove(key: string): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.config.S3_BUCKET, Key: key }));
    } catch (e) {
      this.logger.warn(`Could not delete ${key}: ${String(e)}`);
    }
  }

  /** A signed GET link, or null when storage is not configured. */
  async signedUrl(key: string): Promise<string | null> {
    if (!this.signer) return null;
    return getSignedUrl(this.signer, new GetObjectCommand({ Bucket: this.config.S3_BUCKET, Key: key }), {
      expiresIn: SIGNED_URL_SECONDS,
    });
  }

  private require(): S3Client {
    if (!this.client)
      throw new AppError('provider_not_configured', 'File storage is not set up on the server.');
    return this.client;
  }

  /** Outside production the bucket is created on first use; in production it is provisioned. */
  private ensureBucket(client: S3Client): Promise<void> {
    this.bucketReady ??= (async () => {
      const Bucket = this.config.S3_BUCKET;
      try {
        await client.send(new HeadBucketCommand({ Bucket }));
      } catch (e) {
        if (this.config.NODE_ENV === 'production') throw e;
        await client.send(new CreateBucketCommand({ Bucket }));
      }
    })().catch((e) => {
      this.bucketReady = null;
      throw e;
    });
    return this.bucketReady;
  }
}
