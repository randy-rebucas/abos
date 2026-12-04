import { gs1CheckDigit, isValidBarcode } from '@abos/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  asTenant,
  createTenant,
  type Harness,
  roleIdByKey,
  type SignedIn,
  signUp,
  startHarness,
} from './helpers.js';

/** A 1×1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

let h: Harness;
let owner: SignedIn;
let tenant: string;
let foodCategory: string;

const T = () => asTenant(owner, tenant);

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Fin & Fern');
  const cats = await h.http().get('/api/v1/product-categories').set(T()).expect(200);
  foodCategory = cats.body.items.find((c: { name: string }) => c.name === 'Fish food').id;
});
afterAll(async () => {
  await h.close();
});

async function createFlakes(sku = 'FLK-50', barcode?: string) {
  const res = await h
    .http()
    .post('/api/v1/products')
    .set(T())
    .send({
      name: 'Tropical flakes',
      brand: 'ReefCo',
      categoryId: foodCategory,
      stockUnit: 'can',
      trackExpiry: true,
      variants: [
        { sku, name: '50 g', price: 18500, barcodes: barcode ? [{ code: barcode, kind: 'ean13' }] : [] },
        { sku: `${sku}-B`, name: '100 g', price: 32000 },
      ],
    })
    .expect(201);
  return res.body;
}

describe('barcodes (contracts)', () => {
  it('checks EAN-13 and UPC-A check digits', () => {
    expect(gs1CheckDigit('400638133393')).toBe(1);
    expect(isValidBarcode('ean13', '4006381333931')).toBe(true);
    expect(isValidBarcode('ean13', '4006381333932')).toBe(false);
    expect(isValidBarcode('upc_a', '036000291452')).toBe(true);
    expect(isValidBarcode('code128', 'SHOP-001')).toBe(true);
  });
});

describe('categories', () => {
  it('starts with the spec’s categories, and refuses a cycle', async () => {
    const cats = await h.http().get('/api/v1/product-categories').set(T()).expect(200);
    expect(cats.body.items.map((c: { name: string }) => c.name)).toEqual(
      expect.arrayContaining(['Fish food', 'Pumps', 'Test kits', 'Aquarium medications']),
    );
    const parent = await h
      .http()
      .post('/api/v1/product-categories')
      .set(T())
      .send({ name: 'Plants' })
      .expect(201);
    const child = await h
      .http()
      .post('/api/v1/product-categories')
      .set(T())
      .send({ name: 'Mosses', parentId: parent.body.id })
      .expect(201);
    await h
      .http()
      .patch(`/api/v1/product-categories/${parent.body.id}`)
      .set(T())
      .send({ parentId: child.body.id })
      .expect(400);
    const dup = await h
      .http()
      .post('/api/v1/product-categories')
      .set(T())
      .send({ name: 'Plants' })
      .expect(409);
    expect(dup.body.error.code).toBe('name_taken');
  });
});

describe('products', () => {
  it('creates a product with variants in the tenant currency, audited', async () => {
    const p = await createFlakes('FLK-50', '4006381333931');
    expect(p).toMatchObject({
      name: 'Tropical flakes',
      stockUnit: 'can',
      trackExpiry: true,
      taxClass: 'vat',
    });
    expect(p.variants.map((v: { sku: string; currency: string }) => [v.sku, v.currency])).toEqual([
      ['FLK-50', 'PHP'],
      ['FLK-50-B', 'PHP'],
    ]);
    expect(p.variants[0].barcodes[0]).toMatchObject({
      code: '4006381333931',
      kind: 'ean13',
      generated: false,
    });
    const audit = await h
      .http()
      .get('/api/v1/audit-logs')
      .set(T())
      .query({ entityType: 'product' })
      .expect(200);
    expect(audit.body.items[0]).toMatchObject({ action: 'product.created', entityId: p.id });
  });

  it('refuses a bad barcode, a taken SKU and a taken barcode', async () => {
    const bad = await h
      .http()
      .post('/api/v1/products')
      .set(T())
      .send({
        name: 'X',
        variants: [{ sku: 'X-1', price: 1, barcodes: [{ code: '4006381333932', kind: 'ean13' }] }],
      })
      .expect(400);
    expect(bad.body.error.code).toBe('validation_failed');
    const sku = await h
      .http()
      .post('/api/v1/products')
      .set(T())
      .send({ name: 'Y', variants: [{ sku: 'flk-50', price: 1 }] }) // SKUs are upper-cased
      .expect(409);
    expect(sku.body.error.code).toBe('sku_taken');
    const code = await h
      .http()
      .post('/api/v1/products')
      .set(T())
      .send({
        name: 'Z',
        variants: [{ sku: 'Z-1', price: 1, barcodes: [{ code: '4006381333931', kind: 'ean13' }] }],
      })
      .expect(409);
    expect(code.body.error.code).toBe('barcode_taken');
  });

  it('generates an in-store EAN-13 and finds the product by scanning it', async () => {
    const p = await createFlakes('GEN-1');
    const variant = p.variants[1];
    const res = await h
      .http()
      .post(`/api/v1/product-variants/${variant.id}/barcodes`)
      .set(T())
      .send({ generate: true })
      .expect(201);
    const generated = res.body.variants.find((v: { id: string }) => v.id === variant.id).barcodes[0];
    expect(generated.generated).toBe(true);
    expect(generated.code).toMatch(/^20\d{11}$/);
    expect(isValidBarcode('ean13', generated.code)).toBe(true);
    const found = await h.http().get('/api/v1/products').set(T()).query({ code: generated.code }).expect(200);
    expect(found.body.items.map((x: { id: string }) => x.id)).toEqual([p.id]);
    const bySku = await h.http().get('/api/v1/products').set(T()).query({ code: 'gen-1-b' }).expect(200);
    expect(bySku.body.items.map((x: { id: string }) => x.id)).toEqual([p.id]);
  });

  it('searches, pages and filters', async () => {
    for (const n of ['Airline tubing', 'Air pump 2W', 'Air stone']) {
      await h
        .http()
        .post('/api/v1/products')
        .set(T())
        .send({ name: n, variants: [{ sku: n.replace(/\W/g, ''), price: 5000 }] })
        .expect(201);
    }
    const first = await h.http().get('/api/v1/products').set(T()).query({ q: 'air', limit: 2 }).expect(200);
    // The database's collation orders names as people expect (spaces are ignored at first).
    expect(first.body.items.map((x: { name: string }) => x.name)).toEqual(['Airline tubing', 'Air pump 2W']);
    const second = await h
      .http()
      .get('/api/v1/products')
      .set(T())
      .query({ q: 'air', limit: 2, cursor: first.body.nextCursor })
      .expect(200);
    expect(second.body.items.map((x: { name: string }) => x.name)).toEqual(['Air stone']);
    expect(second.body.nextCursor).toBeNull();
    const food = await h
      .http()
      .get('/api/v1/products')
      .set(T())
      .query({ categoryId: foodCategory })
      .expect(200);
    expect(food.body.items.every((x: { categoryId: string }) => x.categoryId === foodCategory)).toBe(true);
    expect(food.body.items[0]).toMatchObject({ priceMin: 18500, priceMax: 32000, currency: 'PHP' });
  });

  it('archives instead of deleting, and reprices a variant', async () => {
    const p = await createFlakes('ARC-1');
    const v = p.variants[0];
    const repriced = await h
      .http()
      .patch(`/api/v1/product-variants/${v.id}`)
      .set(T())
      .send({ price: 19900 })
      .expect(200);
    expect(repriced.body.variants[0].price).toBe(19900);
    const archived = await h
      .http()
      .patch(`/api/v1/products/${p.id}`)
      .set(T())
      .send({ status: 'archived' })
      .expect(200);
    expect(archived.body.status).toBe('archived');
    const active = await h
      .http()
      .get('/api/v1/products')
      .set(T())
      .query({ status: 'active', q: 'ARC-1' })
      .expect(200);
    expect(active.body.items).toHaveLength(0);
  });

  it('sets and clears a branch price', async () => {
    const p = await createFlakes('BRP-1');
    const branches = await h.http().get('/api/v1/branches').set(T()).expect(200);
    const main = branches.body.items[0].id;
    const v = p.variants[0];
    const set = await h
      .http()
      .post(`/api/v1/product-variants/${v.id}/branch-prices`)
      .set(T())
      .send({ branchId: main, price: 17500 })
      .expect(200);
    expect(set.body.variants[0].branchPrices).toEqual([{ branchId: main, price: 17500 }]);
    const cleared = await h
      .http()
      .post(`/api/v1/product-variants/${v.id}/branch-prices`)
      .set(T())
      .send({ branchId: main, price: null })
      .expect(200);
    expect(cleared.body.variants[0].branchPrices).toEqual([]);
  });
});

describe('images', () => {
  it('stores an image under the tenant prefix and serves it by signed link', async () => {
    const p = await createFlakes('IMG-1');
    const res = await h
      .http()
      .post(`/api/v1/products/${p.id}/images`)
      .set(T())
      .set('Content-Type', 'image/png')
      .send(PNG)
      .expect(201);
    const img = res.body.images[0];
    expect(img).toMatchObject({ contentType: 'image/png', sizeBytes: PNG.length });
    const rows = await h.owner.db.execute<{ storage_key: string }>(
      sql`select storage_key from product_images where id = ${img.id}`,
    );
    expect(rows[0]!.storage_key.startsWith(`tenants/${tenant}/products/${p.id}/`)).toBe(true);
    const file = await fetch(img.url);
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).equals(PNG)).toBe(true);
    const list = await h.http().get('/api/v1/products').set(T()).query({ q: 'IMG-1' }).expect(200);
    expect(list.body.items[0].thumbnailUrl).toContain('X-Amz-Signature');

    const removed = await h.http().delete(`/api/v1/product-images/${img.id}`).set(T()).expect(200);
    expect(removed.body.images).toEqual([]);
    expect((await fetch(img.url)).status).toBe(404);
  });

  it('refuses a file that is not the image it claims to be', async () => {
    const p = await createFlakes('IMG-2');
    const res = await h
      .http()
      .post(`/api/v1/products/${p.id}/images`)
      .set(T())
      .set('Content-Type', 'image/jpeg')
      .send(PNG)
      .expect(400);
    expect(res.body.error.code).toBe('image_invalid');
    await h
      .http()
      .post(`/api/v1/products/${p.id}/images`)
      .set(T())
      .set('Content-Type', 'image/png')
      .send(Buffer.from('not a png at all'))
      .expect(400);
  });
});

describe('who may see and change the catalog', () => {
  it('lets every member read it but only catalog.manage change it', async () => {
    const p = await createFlakes('PERM-1');
    const cashier = await addMember(h, owner, tenant, {
      roleIds: [await roleIdByKey(h, owner, tenant, 'cashier')],
    });
    await h.http().get(`/api/v1/products/${p.id}`).set(asTenant(cashier, tenant)).expect(200);
    await h
      .http()
      .patch(`/api/v1/products/${p.id}`)
      .set(asTenant(cashier, tenant))
      .send({ name: 'Mine' })
      .expect(403);
    const inv = await addMember(h, owner, tenant, {
      roleIds: [await roleIdByKey(h, owner, tenant, 'inventory_manager')],
    });
    await h
      .http()
      .patch(`/api/v1/products/${p.id}`)
      .set(asTenant(inv, tenant))
      .send({ name: 'Flakes' })
      .expect(200);
  });

  it('never shows or changes another tenant’s products', async () => {
    const p = await createFlakes('ISO-1');
    const other = await signUp(h, 'other');
    const t2 = await createTenant(h, other, 'Other Shop');
    await h.http().get(`/api/v1/products/${p.id}`).set(asTenant(other, t2)).expect(404);
    await h
      .http()
      .patch(`/api/v1/products/${p.id}`)
      .set(asTenant(other, t2))
      .send({ name: 'Taken' })
      .expect(404);
    await h
      .http()
      .post(`/api/v1/product-variants/${p.variants[0].id}/barcodes`)
      .set(asTenant(other, t2))
      .send({ generate: true })
      .expect(404);
    const search = await h
      .http()
      .get('/api/v1/products')
      .set(asTenant(other, t2))
      .query({ q: 'ISO-1' })
      .expect(200);
    expect(search.body.items).toEqual([]);
    // Asking for the product with the other tenant's header is refused outright.
    await h.http().get(`/api/v1/products/${p.id}`).set(asTenant(other, tenant)).expect(403);
  });
});
