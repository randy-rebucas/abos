import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  emailedToken,
  type Harness,
  lastEvent,
  PASSWORD,
  signIn,
  signUp,
  startHarness,
  totpFor,
  uniqueEmail,
} from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});

describe('registration and email verification', () => {
  it('answers the same way for new and existing addresses', async () => {
    const email = uniqueEmail();
    const first = await h
      .http()
      .post('/api/v1/auth/register')
      .send({ email, password: PASSWORD, name: 'A' })
      .expect(202);
    const second = await h
      .http()
      .post('/api/v1/auth/register')
      .send({ email, password: PASSWORD, name: 'B' })
      .expect(202);
    expect(second.body).toEqual(first.body);
    // The account holder is told someone tried to register again.
    const notice = await lastEvent(h, 'user.registration_existing', email);
    expect(notice.userId).toBeTruthy();
  });

  it('normalizes the email and rejects short passwords', async () => {
    const res = await h
      .http()
      .post('/api/v1/auth/register')
      .send({ email: 'x@example.test', password: 'short', name: 'A' })
      .expect(400);
    expect(res.body.error.code).toBe('validation_failed');
    const email = uniqueEmail('Mixed');
    await h
      .http()
      .post('/api/v1/auth/register')
      .send({ email: email.toUpperCase(), password: PASSWORD, name: 'M' })
      .expect(202);
    await lastEvent(h, 'user.registered', email.toLowerCase());
  });

  it('verifies the email once, with the emailed token only', async () => {
    const user = await signUp(h, 'verify', false);
    let me = await h.http().get('/api/v1/auth/me').set(user.auth).expect(200);
    expect(me.body.user.emailVerified).toBe(false);

    await h
      .http()
      .post('/api/v1/auth/verify-email')
      .send({ token: 'a'.repeat(43) })
      .expect(400);
    const event = await lastEvent(h, 'user.registered', user.email);
    const token = emailedToken('email_verification', event.tokenId!);
    await h.http().post('/api/v1/auth/verify-email').send({ token }).expect(204);
    const reused = await h.http().post('/api/v1/auth/verify-email').send({ token }).expect(400);
    expect(reused.body.error.code).toBe('token_invalid');
    me = await h.http().get('/api/v1/auth/me').set(user.auth).expect(200);
    expect(me.body.user.emailVerified).toBe(true);
  });

  it('never stores the emailed token', async () => {
    const user = await signUp(h, 'stored', false);
    const event = await lastEvent(h, 'user.registered', user.email);
    const token = emailedToken('email_verification', event.tokenId!);
    const rows = await h.owner.db.execute(sql`select 1 from user_tokens where token_hash = ${token}`);
    expect(rows).toHaveLength(0);
    const events = await h.owner.db.execute(
      sql`select 1 from outbox_events where payload::text like ${`%${token}%`}`,
    );
    expect(events).toHaveLength(0);
  });
});

describe('sign-in, refresh and sign-out', () => {
  it('refuses a wrong password with a generic error', async () => {
    const user = await signUp(h, 'wrong');
    for (const email of [user.email, uniqueEmail('nobody')]) {
      const res = await h
        .http()
        .post('/api/v1/auth/login')
        .send({ email, password: 'not the password!' })
        .expect(401);
      expect(res.body.error.code).toBe('invalid_credentials');
    }
  });

  it('sets the refresh token as an httpOnly, strict cookie for web clients', async () => {
    const user = await signUp(h, 'cookie');
    const res = await h
      .http()
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: PASSWORD })
      .expect(200);
    expect(res.body.refreshToken).toBeUndefined();
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/abos_rt=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);

    const refreshed = await h
      .http()
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookie.split(';')[0]!)
      .send({})
      .expect(200);
    expect(refreshed.body.accessToken).toBeTruthy();
    expect(String(refreshed.headers['set-cookie'])).toMatch(/abos_rt=/);
  });

  it('rotates refresh tokens and ends the session when an old one is replayed', async () => {
    const user = await signUp(h, 'rotate');
    const first = await h
      .http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: user.refreshToken })
      .expect(200);
    expect(first.body.refreshToken).not.toBe(user.refreshToken);

    // Replay after the grace window: simulate by ageing the used token.
    await h.owner.db.execute(
      sql`update refresh_tokens set used_at = now() - interval '1 minute' where used_at is not null`,
    );
    const replay = await h
      .http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: user.refreshToken })
      .expect(401);
    expect(replay.body.error.code).toBe('session_expired');
    // The whole session is gone: the new refresh token and the access token stop working.
    await h.http().post('/api/v1/auth/refresh').send({ refreshToken: first.body.refreshToken }).expect(401);
    await h
      .http()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${first.body.accessToken}`)
      .expect(401);
  });

  it('tolerates two tabs refreshing with the same token at once', async () => {
    const user = await signUp(h, 'tabs');
    await h.http().post('/api/v1/auth/refresh').send({ refreshToken: user.refreshToken }).expect(200);
    await h.http().post('/api/v1/auth/refresh').send({ refreshToken: user.refreshToken }).expect(200);
  });

  it('signs out immediately, even with an unexpired access token', async () => {
    const user = await signUp(h, 'logout');
    await h.http().post('/api/v1/auth/logout').set(user.auth).expect(204);
    const res = await h.http().get('/api/v1/auth/me').set(user.auth).expect(401);
    expect(res.body.error.code).toBe('session_expired');
  });

  it('lists sessions and revokes another one', async () => {
    const user = await signUp(h, 'sessions');
    const second = await signIn(h, user.email);
    const list = await h.http().get('/api/v1/auth/sessions').set(user.auth).expect(200);
    expect(list.body.items).toHaveLength(2);
    const other = list.body.items.find((s: { current: boolean }) => !s.current);
    await h.http().delete(`/api/v1/auth/sessions/${other.id}`).set(user.auth).expect(204);
    await h.http().get('/api/v1/auth/me').set(second.auth).expect(401);
    await h.http().get('/api/v1/auth/me').set(user.auth).expect(200);
  });
});

describe('password reset and change', () => {
  it('resets the password with the emailed link and ends every session', async () => {
    const user = await signUp(h, 'reset');
    const unknown = await h
      .http()
      .post('/api/v1/auth/password-reset/request')
      .send({ email: uniqueEmail('ghost') })
      .expect(202);
    const known = await h
      .http()
      .post('/api/v1/auth/password-reset/request')
      .send({ email: user.email })
      .expect(202);
    expect(known.body).toEqual(unknown.body);

    const event = await lastEvent(h, 'user.password_reset_requested', user.email);
    const token = emailedToken('password_reset', event.tokenId!);
    const newPassword = 'a completely new passphrase';
    await h
      .http()
      .post('/api/v1/auth/password-reset/confirm')
      .send({ token, password: newPassword })
      .expect(204);
    await h.http().get('/api/v1/auth/me').set(user.auth).expect(401);
    await h.http().post('/api/v1/auth/login').send({ email: user.email, password: PASSWORD }).expect(401);
    await h.http().post('/api/v1/auth/login').send({ email: user.email, password: newPassword }).expect(200);
    await h
      .http()
      .post('/api/v1/auth/password-reset/confirm')
      .send({ token, password: newPassword })
      .expect(400);
    await lastEvent(h, 'user.password_changed', user.email);
  });

  it('changes the password with the current one and keeps only this session', async () => {
    const user = await signUp(h, 'change');
    const other = await signIn(h, user.email);
    await h
      .http()
      .post('/api/v1/auth/password')
      .set(user.auth)
      .send({ currentPassword: 'wrong wrong wrong', newPassword: 'another long passphrase' })
      .expect(401);
    await h
      .http()
      .post('/api/v1/auth/password')
      .set(user.auth)
      .send({ currentPassword: PASSWORD, newPassword: 'another long passphrase' })
      .expect(204);
    await h.http().get('/api/v1/auth/me').set(user.auth).expect(200);
    await h.http().get('/api/v1/auth/me').set(other.auth).expect(401);
  });
});

describe('two-step verification', () => {
  it('enables TOTP, then requires it at sign-in, refusing replayed codes', async () => {
    const user = await signUp(h, 'mfa');
    const setup = await h.http().post('/api/v1/auth/mfa/setup').set(user.auth).expect(200);
    expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\/ABOS/);
    const secret: string = setup.body.secret;

    await h.http().post('/api/v1/auth/mfa/enable').set(user.auth).send({ code: '000000' }).expect(400);
    const code = totpFor(secret);
    const enabled = await h.http().post('/api/v1/auth/mfa/enable').set(user.auth).send({ code }).expect(200);
    expect(enabled.body.recoveryCodes).toHaveLength(10);

    const login = await h
      .http()
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: PASSWORD })
      .expect(200);
    expect(login.body).toEqual({ mfaRequired: true, mfaToken: expect.any(String) });
    expect(login.headers['set-cookie']).toBeUndefined();

    // The code used to enable is spent.
    const replay = await h
      .http()
      .post('/api/v1/auth/mfa/verify')
      .send({ mfaToken: login.body.mfaToken, code })
      .expect(400);
    expect(replay.body.error.code).toBe('mfa_invalid_code');

    const next = totpFor(secret, 30);
    const ok = await h
      .http()
      .post('/api/v1/auth/mfa/verify')
      .send({ mfaToken: login.body.mfaToken, code: next, tokenDelivery: 'body' })
      .expect(200);
    const me = await h
      .http()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${ok.body.accessToken}`)
      .expect(200);
    expect(me.body.session.mfaVerified).toBe(true);
    expect(me.body.user.mfaEnabled).toBe(true);

    // A recovery code works once.
    const recovery = enabled.body.recoveryCodes[0];
    const again = await h
      .http()
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: PASSWORD })
      .expect(200);
    await h
      .http()
      .post('/api/v1/auth/mfa/verify')
      .send({ mfaToken: again.body.mfaToken, recoveryCode: recovery })
      .expect(200);
    const third = await h
      .http()
      .post('/api/v1/auth/login')
      .send({ email: user.email, password: PASSWORD })
      .expect(200);
    await h
      .http()
      .post('/api/v1/auth/mfa/verify')
      .send({ mfaToken: third.body.mfaToken, recoveryCode: recovery })
      .expect(400);
  });

  it('refuses a forged challenge token', async () => {
    const res = await h
      .http()
      .post('/api/v1/auth/mfa/verify')
      .send({ mfaToken: 'not-a-jwt', code: '123456' })
      .expect(400);
    expect(res.body.error.code).toBe('token_invalid');
  });

  it('stores the TOTP secret encrypted', async () => {
    const user = await signUp(h, 'mfa-enc');
    const setup = await h.http().post('/api/v1/auth/mfa/setup').set(user.auth).expect(200);
    const rows = await h.owner.db.execute<{ s: string }>(
      sql`select mfa_pending_secret_enc as s from users where id = ${user.userId}`,
    );
    expect(rows[0]!.s).toBeTruthy();
    expect(rows[0]!.s).not.toContain(setup.body.secret);
  });
});

describe('rate limits', () => {
  it('throttles repeated sign-in attempts from one address', async () => {
    const strict = await startHarness({ RATE_LIMIT_MULTIPLIER: '1' });
    try {
      const email = uniqueEmail('throttle');
      let last = 0;
      for (let i = 0; i < 21; i++) {
        last = (await strict.http().post('/api/v1/auth/login').send({ email, password: 'nope nope nope' }))
          .status;
      }
      expect(last).toBe(429);
    } finally {
      await strict.close();
    }
  });
});
