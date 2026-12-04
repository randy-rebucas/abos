import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { RequestMethod } from '@nestjs/common';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildOpenApiDocument, ROUTES } from '../src/openapi/document.js';
import { asTenant, createTenant, type Harness, type SignedIn, signUp, startHarness } from './helpers.js';

let h: Harness;
let user: SignedIn;
let tenant: string;

beforeAll(async () => {
  h = await startHarness();
  user = await signUp(h, 'platform');
  tenant = await createTenant(h, user);
});
afterAll(async () => {
  await h.close();
});

function registeredRoutes(): string[] {
  const discovery = h.running.app.get(DiscoveryService);
  const scanner = h.running.app.get(MetadataScanner);
  const out: string[] = [];
  for (const wrapper of discovery.getControllers()) {
    const instance = wrapper.instance as object | undefined;
    if (!instance || !wrapper.metatype) continue;
    const base = String(Reflect.getMetadata(PATH_METADATA, wrapper.metatype) ?? '');
    const proto = Object.getPrototypeOf(instance) as Record<string, unknown>;
    for (const name of scanner.getAllMethodNames(proto)) {
      const handler = proto[name] as object;
      const path = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      if (path === undefined || method === undefined) continue;
      const full = `/${[base, path].filter((p) => p && p !== '/').join('/')}`
        .replace(/\/+/g, '/')
        .replace(/:(\w+)/g, '{$1}');
      out.push(`${RequestMethod[method]!.toLowerCase()} ${full}`);
    }
  }
  return out.sort();
}

describe('OpenAPI', () => {
  it('documents exactly the registered routes', () => {
    const documented = ROUTES.map((r) => `${r.method} ${r.path}`).sort();
    expect(documented).toEqual(registeredRoutes());
  });

  it('matches the committed docs/api/openapi.json (run `pnpm --filter @abos/api openapi`)', () => {
    const committed = JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../../../docs/api/openapi.json'), 'utf8'),
    );
    expect(committed).toEqual(JSON.parse(JSON.stringify(buildOpenApiDocument())));
  });

  it('serves the document', async () => {
    const res = await h.http().get('/api/v1/openapi.json').expect(200);
    expect(res.body.paths['/auth/login'].post).toBeTruthy();
  });
});

describe('errors', () => {
  it('uses one error shape for unknown routes, bad JSON and missing auth', async () => {
    const notFound = await h.http().get('/api/v1/nowhere').set(user.auth).expect(404);
    expect(notFound.body).toEqual({ error: { code: 'not_found', message: expect.any(String) } });
    const badJson = await h
      .http()
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send('{oops')
      .expect(400);
    expect(badJson.body.error.code).toBe('validation_failed');
    const anon = await h.http().get('/api/v1/auth/me').expect(401);
    expect(anon.body.error.code).toBe('unauthenticated');
  });

  it('reports field problems in details', async () => {
    const res = await h
      .http()
      .post('/api/v1/branches')
      .set(asTenant(user, tenant))
      .send({ code: '!!', name: '' })
      .expect(400);
    expect(res.body.error.details).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'code' })]),
    );
  });
});

describe('idempotency keys', () => {
  it('replays the stored response for a retried write', async () => {
    const headers = { ...asTenant(user, tenant), 'Idempotency-Key': 'create-branch-0001' };
    const body = { code: 'IDEM', name: 'Idempotent branch' };
    const first = await h.http().post('/api/v1/branches').set(headers).send(body).expect(201);
    const retry = await h.http().post('/api/v1/branches').set(headers).send(body).expect(201);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.body).toEqual(first.body);
    const list = await h.http().get('/api/v1/branches').set(asTenant(user, tenant)).expect(200);
    expect(list.body.items.filter((b: { code: string }) => b.code === 'IDEM')).toHaveLength(1);
  });

  it('refuses the same key with a different body', async () => {
    const headers = { ...asTenant(user, tenant), 'Idempotency-Key': 'create-branch-0002' };
    await h.http().post('/api/v1/branches').set(headers).send({ code: 'IDEM2', name: 'A' }).expect(201);
    const res = await h
      .http()
      .post('/api/v1/branches')
      .set(headers)
      .send({ code: 'IDEM3', name: 'B' })
      .expect(422);
    expect(res.body.error.code).toBe('idempotency_key_reused');
  });

  it('lets a failed attempt be retried with the same key', async () => {
    const headers = { ...asTenant(user, tenant), 'Idempotency-Key': 'create-branch-0003' };
    await h
      .http()
      .post('/api/v1/branches')
      .set(headers)
      .send({ code: 'IDEM', name: 'Duplicate code' })
      .expect(409);
    await h
      .http()
      .post('/api/v1/branches')
      .set(headers)
      .send({ code: 'IDEM', name: 'Duplicate code' })
      .expect(409);
  });
});

describe('health', () => {
  it('reports ready', async () => {
    await h.http().get('/api/v1/health').expect(200, { status: 'ok' });
  });
});
