import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { appendAudit, createDatabase, type Tx } from '@abos/database';
import { sql } from 'drizzle-orm';
import { sniffImage } from '../catalog/products.js';
import { StorageService } from '../common/storage.js';
import { loadConfig } from '../config.js';

/**
 * Attaches the licensed catalog photos in apps/web-storefront/public/catalog (manifest.json, credits in
 * CREDITS.md) to one business's products and species listings, by exact name (then case-insensitive).
 * Items that already have a picture are left alone, so a shop's own photos are never replaced and the
 * command can be run again after new items are added. Each picture goes through the same storage path
 * and rows as an upload (tenants/<id>/products|listings/…, product_images or species_listing_images) with
 * an audit row. Needs DATABASE_OWNER_URL and the S3_* settings.
 *
 *   pnpm catalog:images <tenant-slug> [--dry-run] [--dir <catalog folder>]
 */

interface Entry {
  file: string;
  match: 'specific' | 'category';
}
interface Manifest {
  products: Record<string, Entry>;
  livestock: Record<string, Entry>;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function lookup(map: Record<string, Entry>): (name: string) => Entry | undefined {
  const folded = new Map(Object.entries(map).map(([k, v]) => [k.trim().toLowerCase(), v]));
  return (name) => map[name] ?? folded.get(name.trim().toLowerCase());
}

async function main(): Promise<void> {
  const slug = process.argv[2];
  if (!slug || slug.startsWith('--')) {
    console.error('Usage: pnpm catalog:images <tenant-slug> [--dry-run] [--dir <catalog folder>]');
    process.exit(2);
  }
  const dryRun = process.argv.includes('--dry-run');
  const dir = arg('--dir') ?? fileURLToPath(new URL('../../../web-storefront/public/catalog/', import.meta.url));
  const url = process.env.DATABASE_OWNER_URL;
  if (!url) throw new Error('DATABASE_OWNER_URL is not set.');
  const storage = new StorageService(loadConfig());
  if (!storage.configured && !dryRun) throw new Error('File storage (S3_*) is not configured.');

  const manifest = JSON.parse(await readFile(`${dir}/manifest.json`, 'utf8')) as Manifest;
  const productEntry = lookup(manifest.products);
  const listingEntry = lookup(manifest.livestock);
  const files = new Map<string, Buffer>();
  const fileOf = async (rel: string): Promise<Buffer> => {
    let buf = files.get(rel);
    if (!buf) {
      buf = await readFile(`${dir}/${rel}`);
      files.set(rel, buf);
    }
    return buf;
  };

  const { db, close } = createDatabase(url, { max: 1 });
  try {
    const t = await db.execute<{ id: string }>(sql`select id from tenants where slug = ${slug}`);
    const tenantId = t[0]?.id;
    if (!tenantId) throw new Error(`No business with the slug "${slug}".`);

    const products = await db.execute<{ id: string; name: string }>(sql`
      select p.id, p.name from products p
      where p.tenant_id = ${tenantId}::uuid and p.kind = 'product'
        and not exists (select 1 from product_images i where i.tenant_id = p.tenant_id and i.product_id = p.id)
      order by p.name`);
    const listings = await db.execute<{ id: string; name: string }>(sql`
      select l.id, l.name from species_listings l
      where l.tenant_id = ${tenantId}::uuid
        and not exists (select 1 from species_listing_images i where i.tenant_id = l.tenant_id and i.listing_id = l.id)
      order by l.name`);

    const counts = { products: 0, listings: 0, missing: [] as string[] };
    const attach = async (
      kind: 'products' | 'listings',
      item: { id: string; name: string },
      entry: Entry,
      insert: (tx: Tx, key: string, type: string, size: number) => Promise<string>,
      action: string,
      entityType: string,
    ) => {
      const body = await fileOf(entry.file);
      const type = sniffImage(body);
      if (!type) throw new Error(`${entry.file} is not a JPEG, PNG or WebP image.`);
      if (dryRun) {
        counts[kind] += 1;
        return;
      }
      const key = StorageService.tenantKey(tenantId, kind, item.id, `${randomUUID()}.${type.split('/')[1]!}`);
      await storage.put(key, body, type);
      try {
        await db.transaction(async (tx) => {
          const imageId = await insert(tx, key, type, body.length);
          await appendAudit(tx, {
            tenantId,
            actorUserId: null,
            action,
            entityType,
            entityId: item.id,
            metadata: { imageId, sizeBytes: body.length, source: 'catalog-images', file: entry.file },
          });
        });
      } catch (e) {
        await storage.remove(key);
        throw e;
      }
      counts[kind] += 1;
    };

    for (const p of products) {
      const entry = productEntry(p.name);
      if (!entry) {
        counts.missing.push(`product: ${p.name}`);
        continue;
      }
      await attach(
        'products',
        p,
        entry,
        async (tx, key, type, size) => {
          const r = await tx.execute<{ id: string }>(sql`
            insert into product_images (tenant_id, product_id, storage_key, content_type, size_bytes, sort_order)
            values (${tenantId}::uuid, ${p.id}::uuid, ${key}, ${type}, ${size}, 0) returning id`);
          return r[0]!.id;
        },
        'product.image_added',
        'product',
      );
    }
    for (const l of listings) {
      const entry = listingEntry(l.name);
      if (!entry) {
        counts.missing.push(`listing: ${l.name}`);
        continue;
      }
      await attach(
        'listings',
        l,
        entry,
        async (tx, key, type, size) => {
          const r = await tx.execute<{ id: string }>(sql`
            insert into species_listing_images (tenant_id, listing_id, storage_key, content_type, size_bytes, sort_order)
            values (${tenantId}::uuid, ${l.id}::uuid, ${key}, ${type}, ${size}, 0) returning id`);
          return r[0]!.id;
        },
        'species_listing.image_added',
        'species_listing',
      );
    }

    const verb = dryRun ? 'Would attach' : 'Attached';
    console.log(
      `${verb} ${counts.products} product and ${counts.listings} listing pictures for ${slug} ` +
        '(items that already had a picture were left alone).',
    );
    if (counts.missing.length) {
      console.log(`No picture in the manifest for ${counts.missing.length} items:`);
      for (const m of counts.missing) console.log(`  ${m}`);
    }
  } finally {
    await close();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
