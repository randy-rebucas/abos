import { strToU8, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseCsv } from '../src/imports/spreadsheet.js';
import {
  asTenant,
  createTenant,
  type Harness,
  platformStaff,
  type SignedIn,
  signUp,
  startHarness,
} from './helpers.js';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

let h: Harness;
let owner: SignedIn;
let tenant: string;
const T = () => asTenant(owner, tenant);
const api = (path: string) => `/api/v1${path}`;

beforeAll(async () => {
  h = await startHarness();
  owner = await signUp(h, 'owner');
  tenant = await createTenant(h, owner, 'Import Shop');
});
afterAll(async () => {
  await h.close();
});

function upload(kind: string, body: string | Buffer, mode: 'preview' | 'apply', type = 'text/csv') {
  return h
    .http()
    .post(api(`/imports/${kind}`))
    .query({ mode })
    .set(T())
    .set('Content-Type', type)
    .send(typeof body === 'string' ? Buffer.from(body) : body);
}

/** A minimal XLSX workbook: shared strings, an inline string, numbers and an Excel date serial. */
function xlsx(): Buffer {
  const files = {
    'xl/workbook.xml': strToU8(
      '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Stock" sheetId="1" r:id="rId1"/></sheets></workbook>',
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/data.xml"/></Relationships>',
    ),
    'xl/sharedStrings.xml': strToU8(
      '<sst><si><t>sku</t></si><si><t>warehouse_code</t></si><si><r><t>quan</t></r><r><t>tity</t></r></si><si><t>unit_cost</t></si><si><t>lot_code</t></si><si><t>expiry_date</t></si><si><t>IMP-FOOD</t></si></sst>',
    ),
    'xl/worksheets/data.xml': strToU8(
      '<worksheet><sheetData>' +
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c><c r="F1" t="s"><v>5</v></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>6</v></c><c r="B2" t="inlineStr"><is><t>MAIN</t></is></c><c r="C2"><v>12</v></c><c r="D2"><v>95.5</v></c><c r="E2" t="inlineStr"><is><t>X&amp;1</t></is></c><c r="F2"><v>46752</v></c></row>' +
        '</sheetData></worksheet>',
    ),
  };
  return Buffer.from(zipSync(files));
}

describe('spreadsheet reading', () => {
  it('parses quoted CSV fields', () => {
    expect(parseCsv('a,b\r\n"x, ""y""",2\n')).toEqual([
      ['a', 'b'],
      ['x, "y"', '2'],
    ]);
  });
});

describe('imports', () => {
  it('gives a template with every column', async () => {
    const res = await h.http().get(api('/imports/opening_stock/template')).set(T()).expect(200);
    expect(res.text.split('\n')[0]).toBe('sku,warehouse_code,quantity,unit_cost,lot_code,expiry_date');
  });

  it('reports every bad row with its row number and writes nothing', async () => {
    const csv = [
      'Product Name,SKU,Variant name,Price,Category,Track expiry,Stock unit',
      'Tropical flakes,IMP-FLK,50 g,185.00,Fish food,yes',
      'Tropical flakes,IMP-FLK,100 g,320,Fish food,yes',
      'Heater,IMP-HTR,,abc,No such category,maybe,crate',
    ].join('\n');
    const res = await upload('products', csv, 'apply').expect(200);
    expect(res.body.applied).toBe(false);
    expect(res.body.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ row: 3, column: 'sku' }),
        expect.objectContaining({ row: 4, column: 'price' }),
        expect.objectContaining({ row: 4, column: 'category' }),
        expect.objectContaining({ row: 4, column: 'track_expiry' }),
        {
          row: 4,
          column: 'stock_unit',
          message: expect.stringContaining('Use one of: piece, pack, box'),
        },
      ]),
    );
    const list = await h.http().get(api('/products')).query({ q: 'IMP-' }).set(T()).expect(200);
    expect(list.body.items).toHaveLength(0);
  });

  it('previews without writing, then applies products grouped into variants', async () => {
    const csv = [
      'product_name,sku,variant_name,price,category,brand,stock_unit,track_expiry,barcode',
      'Pellets,imp-food,250 g,"1,250.50",Fish food,ReefCo,jar,yes,4006381333931',
      'Pellets,IMP-FOOD-L,500 g,2200,Fish food,ReefCo,jar,yes,',
      'Air pump,IMP-AIR,,899,Pumps,,PCS,no,',
    ].join('\n');
    const preview = await upload('products', csv, 'preview').expect(200);
    expect(preview.body).toMatchObject({ applied: false, errors: [], created: { products: 2, variants: 3 } });
    expect((await h.http().get(api('/products')).query({ q: 'IMP-' }).set(T())).body.items).toHaveLength(0);

    const applied = await upload('products', csv, 'apply').expect(200);
    expect(applied.body).toMatchObject({ applied: true, errors: [] });
    const list = await h.http().get(api('/products')).query({ q: 'Pellets' }).set(T()).expect(200);
    expect(list.body.items[0]).toMatchObject({ variantCount: 2, priceMin: 125050 });
    const pump = await h.http().get(api('/products')).query({ q: 'Air pump' }).set(T()).expect(200);
    const pumpDetail = await h
      .http()
      .get(api(`/products/${pump.body.items[0].id}`))
      .set(T())
      .expect(200);
    expect(pumpDetail.body.stockUnit).toBe('piece');

    const again = await upload('products', csv, 'apply').expect(200);
    expect(again.body.applied).toBe(false);
    expect(again.body.errors[0].message).toContain('already exists');
  });

  it('imports opening stock from an XLSX file, with lots and Excel dates', async () => {
    const res = await upload('opening_stock', xlsx(), 'apply', XLSX).expect(200);
    expect(res.body).toMatchObject({ applied: true, rows: 1, errors: [] });
    const stock = await h.http().get(api('/inventory/stock')).query({ q: 'IMP-FOOD' }).set(T()).expect(200);
    const line = stock.body.items.find((i: { sku: string }) => i.sku === 'IMP-FOOD');
    expect(line).toMatchObject({ onHand: 12, value: 114600, nearestExpiry: '2027-12-31' });
  });

  it('imports suppliers and their prices', async () => {
    const suppliers = 'code,name,email,payment_terms_days\nimp-sup,Import Supplies,orders@imp.test,15\n';
    expect((await upload('suppliers', suppliers, 'apply').expect(200)).body.applied).toBe(true);
    const prices = 'supplier_code,sku,unit_cost,preferred,min_order_quantity\nIMP-SUP,IMP-AIR,500.00,yes,6\n';
    expect((await upload('supplier_prices', prices, 'apply').expect(200)).body.applied).toBe(true);
    const sup = await h.http().get(api('/suppliers')).query({ q: 'IMP-SUP' }).set(T()).expect(200);
    const items = await h
      .http()
      .get(api(`/suppliers/${sup.body.items[0].id}/products`))
      .set(T())
      .expect(200);
    expect(items.body.items[0]).toMatchObject({
      sku: 'IMP-AIR',
      unitCost: 50000,
      preferred: true,
      minOrderQuantity: 6,
    });
  });

  it('imports species listings, linking published species by scientific name', async () => {
    const curator = await platformStaff(h, 'knowledge');
    const created = await h
      .http()
      .post(api('/platform/species'))
      .set(curator.auth)
      .send({
        scientificName: 'Trigonostigma heteromorpha',
        commonNames: ['Harlequin rasbora'],
        group: 'freshwater_fish',
      })
      .expect(201);
    await h
      .http()
      .post(api(`/platform/species/${created.body.id}/publish`))
      .set(curator.auth)
      .send({})
      .expect(201);

    const bad = [
      'code,name,scientific_name,group,price,individual_tracking,tax_class',
      'imp-ras,Harlequin rasbora,,,45.00,maybe,',
      'IMP-RAS,Twice,,shrimp,abc,,gst',
      ',No code,Unknownia shopii,,10,,',
    ].join('\n');
    const refused = await upload('species_listings', bad, 'apply').expect(200);
    expect(refused.body.applied).toBe(false);
    expect(refused.body.errors).toEqual(
      expect.arrayContaining([
        { row: 2, column: 'group', message: 'Required unless the scientific name is a published species.' },
        { row: 2, column: 'individual_tracking', message: 'Use yes or no.' },
        { row: 3, column: 'price', message: 'Not an amount, e.g. 45.00' },
        { row: 3, column: 'tax_class', message: 'Use vat, vat_exempt or zero_rated.' },
        { row: 3, column: 'code', message: 'This code appears twice in the file.' },
        { row: 4, column: 'group', message: 'Not a published species: give its group.' },
        { row: 4, column: 'code', message: 'Required.' },
      ]),
    );

    const csv = [
      'Code,Name,Scientific name,Group,Size grade,Price,Individual tracking',
      'imp-ras-s,Harlequin rasbora,trigonostigma HETEROMORPHA,,small,45.00,no',
      'IMP-SHR,Cherry shrimp,Neocaridina davidi,Shrimp,,"1,200.00",',
      'IMP-ARO,Silver arowana,,freshwater_fish,30 cm,8500,yes',
    ].join('\n');
    const preview = await upload('species_listings', csv, 'preview').expect(200);
    expect(preview.body).toMatchObject({
      applied: false,
      errors: [],
      created: { listings: 3, linked_to_published_species: 1 },
    });
    const none = await h.http().get(api('/livestock/listings')).query({ q: 'IMP-' }).set(T()).expect(200);
    expect(none.body.items).toHaveLength(0);

    expect((await upload('species_listings', csv, 'apply').expect(200)).body.applied).toBe(true);
    const list = await h.http().get(api('/livestock/listings')).query({ q: 'IMP-' }).set(T()).expect(200);
    const byCode = Object.fromEntries(list.body.items.map((l: { code: string }) => [l.code, l]));
    expect(byCode['IMP-RAS-S']).toMatchObject({
      speciesId: created.body.id,
      scientificName: 'Trigonostigma heteromorpha',
      group: 'freshwater_fish',
      sizeGrade: 'small',
      price: 4500,
    });
    expect(byCode['IMP-SHR']).toMatchObject({
      speciesId: null,
      scientificName: 'Neocaridina davidi',
      group: 'shrimp',
      price: 120000,
      individualTracking: false,
    });
    expect(byCode['IMP-ARO']).toMatchObject({ individualTracking: true, price: 850000 });

    const again = await upload('species_listings', csv, 'apply').expect(200);
    expect(again.body.applied).toBe(false);
    expect(again.body.errors[0]).toMatchObject({
      column: 'code',
      message: 'A listing with this code already exists.',
    });
  });

  it('refuses a file whose contents do not match its type', async () => {
    const res = await upload('suppliers', 'code,name\nA,B\n', 'preview', XLSX).expect(400);
    expect(res.body.error.code).toBe('file_invalid');
  });
});
