import { createHash } from 'node:crypto';
import { AI_PHOTO_MAX_BYTES, AI_PHOTO_MAX_EDGE, AI_PHOTO_MIN_EDGE, AI_PHOTO_TYPES } from '@abos/contracts';
import sharp from 'sharp';
import type { AppRequest } from './request.js';
import { AppError } from './errors.js';

export interface EncodedPhoto {
  data: Buffer;
  width: number;
  height: number;
  sha256: string;
}

const INVALID = `Upload a JPEG, PNG or WebP photo of at most ${AI_PHOTO_MAX_BYTES / 1024 / 1024} MB, at least ${AI_PHOTO_MIN_EDGE} pixels on each side.`;

/** Detects the photo type from its first bytes; the Content-Type header alone is not trusted. */
function sniff(buf: Buffer): (typeof AI_PHOTO_TYPES)[number] | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (
    buf.length >= 8 &&
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'image/png';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP')
    return 'image/webp';
  return null;
}

/**
 * Checks an uploaded photo and re-encodes it as a JPEG without any metadata (location, camera,
 * owner), turned upright from its orientation tag and scaled to fit AI_PHOTO_MAX_EDGE
 * (ai-and-safety §3). Only the re-encoded photo is stored or sent to a model.
 */
export async function encodePhoto(req: AppRequest, body: unknown): Promise<EncodedPhoto> {
  const declared = String(req.headers['content-type'] ?? '')
    .split(';')[0]!
    .trim();
  if (!Buffer.isBuffer(body) || body.length === 0 || body.length > AI_PHOTO_MAX_BYTES)
    throw new AppError('image_invalid', INVALID);
  const type = sniff(body);
  if (!type || type !== declared) throw new AppError('image_invalid', INVALID);
  return encodePhotoBytes(body);
}

/** Re-encodes JPEG, PNG or WebP bytes as encodePhoto does; also used for evaluation photos read from disk. */
export async function encodePhotoBytes(body: Buffer): Promise<EncodedPhoto> {
  if (!sniff(body)) throw new AppError('image_invalid', INVALID);
  try {
    const { data, info } = await sharp(body, { failOn: 'error', limitInputPixels: 80_000_000 })
      .rotate()
      .resize({
        width: AI_PHOTO_MAX_EDGE,
        height: AI_PHOTO_MAX_EDGE,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 85, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    if (Math.min(info.width, info.height) < AI_PHOTO_MIN_EDGE) throw new AppError('image_invalid', INVALID);
    return {
      data,
      width: info.width,
      height: info.height,
      sha256: createHash('sha256').update(data).digest('hex'),
    };
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError('image_invalid', INVALID);
  }
}
