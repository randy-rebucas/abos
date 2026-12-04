import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOpenApiDocument } from '../openapi/document.js';

/** Writes docs/api/openapi.json. A test fails when the committed file is out of date. */
export const OPENAPI_FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../docs/api/openapi.json',
);

mkdirSync(dirname(OPENAPI_FILE), { recursive: true });
writeFileSync(OPENAPI_FILE, `${JSON.stringify(buildOpenApiDocument(), null, 2)}\n`);
console.log(`Wrote ${OPENAPI_FILE}`);
