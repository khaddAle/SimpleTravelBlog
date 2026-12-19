import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { useTestDatabase } from '../db.js';
import { buildTestApp, cookieValue } from '../helpers.js';
import { User } from '../../src/db/models/User.js';
import { signSessionId } from '../../src/auth/sessionCookie.js';
import * as hash from '../../src/auth/hash.js';

// Real hashing, wrapped so a test can count how many logins reach the check.
vi.mock('../../src/auth/hash.js', async (importActual) => {
  const actual = await importActual<typeof import('../../src/auth/hash.js')>();
  return { ...actual, verifyPassword: vi.fn(actual.verifyPassword) };
});

const { hashPassword } = hash;

describe('auth integration', () => {
  useTestDatabase();

  let app: FastifyInstance;
  let redis: Redis;
  beforeAll(async () => {
    ({ app, redis } = await buildTestApp());
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await redis.flushall();
    await User.create({
      username: 'editor1',
      passwordHash: await hashPassword('correct-password'),
      role: 'editor',
    });
  });

  const login = (username: string, password: string) =>
    request(app.server).post('/api/auth/login').send({ username, password });

  it('logs in with correct credentials and sets sid + csrf cookies', async () => {
    const res = await login('editor1', 'correct-password');
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ username: 'editor1', role: 'editor' });
    const cookies = res.headers['set-cookie'];
    expect(cookieValue(cookies, 'sid')).toBeTruthy();
    expect(cookieValue(cookies, 'csrf')).toBeTruthy();
  });

  it('rejects a wrong password with 401', async () => {
    const res = await login('editor1', 'nope');
    expect(res.status).toBe(401);
  });

  it('is case-insensitive on the username', async () => {
    const res = await login('EDITOR1', 'correct-password');
    expect(res.status).toBe(200);
  });

  it('serves liveness and readiness endpoints', async () => {
    const health = await request(app.server).get('/healthz');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'ok' });
    const ready = await request(app.server).get('/readyz');
    expect(ready.body).toEqual({ status: 'ready' });
  });

  it('blocks /api/auth/me without a session (401)', async () => {
    const res = await request(app.server).get('/api/auth/me');
    expect(res.status).toBe(401);
  });

  it('runs the full login -> me -> CSRF-protected logout flow', async () => {
    const agent = request.agent(app.server);

    const loginRes = await agent.post('/api/auth/login').send({
      username: 'editor1',
      password: 'correct-password',
    });
    expect(loginRes.status).toBe(200);
    const csrf = cookieValue(loginRes.headers['set-cookie'], 'csrf')!;

    const meRes = await agent.get('/api/auth/me');
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.username).toBe('editor1');

    // Mutation without the CSRF header is forbidden.
    const noCsrf = await agent.post('/api/auth/logout');
    expect(noCsrf.status).toBe(403);

    // With the CSRF header it succeeds.
    const logoutRes = await agent.post('/api/auth/logout').set('x-csrf-token', csrf);
    expect(logoutRes.status).toBe(200);

    // Session is gone afterwards.
    const afterLogout = await agent.get('/api/auth/me');
    expect(afterLogout.status).toBe(401);
  });

  it('accepts a session without a version for a user without one', async () => {
    const user = await User.collection.findOne({ username: 'editor1' });
    expect(user).not.toHaveProperty('sessionVersion');
    await redis.set(
      'sess:legacy',
      JSON.stringify({ userId: String(user!._id), csrfSecret: 'c' }),
    );
    const cookie = `sid=${encodeURIComponent(signSessionId('legacy', 'x'.repeat(32)))}`;
    const me = await request(app.server).get('/api/auth/me').set('cookie', cookie);
    expect(me.status).toBe(200);
  });

  describe('change password', () => {
    const newPassword = {
      oldPassword: 'correct-password',
      newPassword: 'brand-new-password',
      newPasswordConfirm: 'brand-new-password',
    };

    /** Log in as editor1 and return an agent + its CSRF token. */
    async function authed(): Promise<{ agent: ReturnType<typeof request.agent>; csrf: string }> {
      const agent = request.agent(app.server);
      const res = await agent
        .post('/api/auth/login')
        .send({ username: 'editor1', password: 'correct-password' });
      return { agent, csrf: cookieValue(res.headers['set-cookie'], 'csrf')! };
    }

    it('changes the password and lets the user log in with the new one', async () => {
      const { agent, csrf } = await authed();
      const res = await agent.post('/api/auth/change-password').set('x-csrf-token', csrf).send({
        oldPassword: 'correct-password',
        newPassword: 'brand-new-password',
        newPasswordConfirm: 'brand-new-password',
      });
      expect(res.status).toBe(200);

      // Old password no longer works; new one does.
      expect((await login('editor1', 'correct-password')).status).toBe(401);
      expect((await login('editor1', 'brand-new-password')).status).toBe(200);
    });

    it('keeps the current session valid after a password change', async () => {
      const { agent, csrf } = await authed();
      await agent.post('/api/auth/change-password').set('x-csrf-token', csrf).send({
        oldPassword: 'correct-password',
        newPassword: 'brand-new-password',
        newPasswordConfirm: 'brand-new-password',
      });
      // The same browser is still authenticated.
      expect((await agent.get('/api/auth/me')).status).toBe(200);
    });

    it('replaces the session: new cookies work, the old ones do not', async () => {
      const agent = request.agent(app.server);
      const first = await agent
        .post('/api/auth/login')
        .send({ username: 'editor1', password: 'correct-password' });
      const oldSid = cookieValue(first.headers['set-cookie'], 'sid')!;
      const oldCsrf = cookieValue(first.headers['set-cookie'], 'csrf')!;

      const res = await agent
        .post('/api/auth/change-password')
        .set('x-csrf-token', oldCsrf)
        .send(newPassword);
      const newCsrf = cookieValue(res.headers['set-cookie'], 'csrf')!;
      expect(newCsrf).not.toBe(oldCsrf);

      const withOldCookie = await request(app.server)
        .get('/api/auth/me')
        .set('cookie', `sid=${oldSid}`);
      expect(withOldCookie.status).toBe(401);
      expect((await agent.post('/api/auth/logout').set('x-csrf-token', newCsrf)).status).toBe(200);
    });

    it('logs out every other device', async () => {
      const here = await authed();
      const other = await authed();
      await here.agent
        .post('/api/auth/change-password')
        .set('x-csrf-token', here.csrf)
        .send(newPassword);
      expect((await other.agent.get('/api/auth/me')).status).toBe(401);
    });

    it('does not overwrite a password that was reset in the meantime', async () => {
      const { agent, csrf } = await authed();
      const resetHash = await hashPassword('reset-by-admin');
      vi.mocked(hash.verifyPassword).mockImplementationOnce(async () => {
        await User.updateOne(
          { username: 'editor1' },
          { $set: { passwordHash: resetHash }, $inc: { sessionVersion: 1 } },
        );
        return true;
      });
      const res = await agent
        .post('/api/auth/change-password')
        .set('x-csrf-token', csrf)
        .send(newPassword);
      expect(res.status).toBe(401);
      expect((await login('editor1', 'brand-new-password')).status).toBe(401);
      expect((await login('editor1', 'reset-by-admin')).status).toBe(200);
    });

    it('keeps other devices logged in when the change is rejected', async () => {
      const here = await authed();
      const other = await authed();
      await here.agent
        .post('/api/auth/change-password')
        .set('x-csrf-token', here.csrf)
        .send({ ...newPassword, oldPassword: 'wrong-current' });
      expect((await other.agent.get('/api/auth/me')).status).toBe(200);
    });

    it('rejects a wrong current password without changing it', async () => {
      const { agent, csrf } = await authed();
      const res = await agent.post('/api/auth/change-password').set('x-csrf-token', csrf).send({
        oldPassword: 'wrong-current',
        newPassword: 'brand-new-password',
        newPasswordConfirm: 'brand-new-password',
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('invalid_current_password');
      // Original password still works.
      expect((await login('editor1', 'correct-password')).status).toBe(200);
    });

    it('blocks further guesses of the current password after 6 failures', async () => {
      const { agent, csrf } = await authed();
      const change = (oldPassword: string) =>
        agent
          .post('/api/auth/change-password')
          .set('x-csrf-token', csrf)
          .send({ ...newPassword, oldPassword });
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) statuses.push((await change('wrong-current')).status);
      expect(statuses).toEqual([400, 400, 400, 400, 400, 429]);
      expect((await change('correct-password')).status).toBe(429);
      // The login has its own counter.
      expect((await login('editor1', 'correct-password')).status).toBe(200);
    });

    it('clears the counter after a successful change', async () => {
      const { agent, csrf } = await authed();
      const change = (token: string, oldPassword: string, next: string) =>
        agent
          .post('/api/auth/change-password')
          .set('x-csrf-token', token)
          .send({ oldPassword, newPassword: next, newPasswordConfirm: next });
      for (let i = 0; i < 5; i++) await change(csrf, 'wrong-current', 'brand-new-password');
      const ok = await change(csrf, 'correct-password', 'brand-new-password');
      expect(ok.status).toBe(200);
      const token = cookieValue(ok.headers['set-cookie'], 'csrf')!;
      expect((await change(token, 'wrong-current', 'another-password')).status).toBe(400);
    });

    it('rejects mismatched new passwords (400)', async () => {
      const { agent, csrf } = await authed();
      const res = await agent.post('/api/auth/change-password').set('x-csrf-token', csrf).send({
        oldPassword: 'correct-password',
        newPassword: 'brand-new-password',
        newPasswordConfirm: 'different-typo',
      });
      expect(res.status).toBe(400);
    });

    it('requires CSRF to change the password', async () => {
      const { agent } = await authed();
      const res = await agent.post('/api/auth/change-password').send({
        oldPassword: 'correct-password',
        newPassword: 'brand-new-password',
        newPasswordConfirm: 'brand-new-password',
      });
      expect(res.status).toBe(403);
    });

    it('blocks an unauthenticated password change (401)', async () => {
      const res = await request(app.server).post('/api/auth/change-password').send({
        oldPassword: 'correct-password',
        newPassword: 'brand-new-password',
        newPasswordConfirm: 'brand-new-password',
      });
      expect(res.status).toBe(401);
    });
  });

  it('rate-limits after 6 bad logins (429)', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await login('editor1', 'bad');
      expect(r.status).toBe(401);
    }
    const sixth = await login('editor1', 'bad');
    expect(sixth.status).toBe(429);

    // Even the correct password is now blocked within the window.
    const blocked = await login('editor1', 'correct-password');
    expect(blocked.status).toBe(429);
  });

  it('starts counting afresh after a successful login', async () => {
    for (let i = 0; i < 5; i++) await login('editor1', 'bad');
    expect((await login('editor1', 'correct-password')).status).toBe(200);
    expect((await login('editor1', 'bad')).status).toBe(401);
  });

  describe('behind a proxy', () => {
    /** The proxy appends the address it saw; everything before it is untrusted. */
    const loginFrom = (forwardedFor: string, password = 'bad') =>
      request(app.server)
        .post('/api/auth/login')
        .set('x-forwarded-for', forwardedFor)
        .send({ username: 'editor1', password });

    it('counts by the address the proxy added, whatever precedes it', async () => {
      const statuses: number[] = [];
      for (let i = 1; i <= 7; i++) {
        statuses.push((await loginFrom(`198.51.100.${i}, 203.0.113.7`)).status);
      }
      expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429]);
    });

    it('looks past private proxy hops to the client', async () => {
      for (let i = 0; i < 6; i++) await loginFrom('203.0.113.7, 10.42.0.9');
      expect(await redis.keys('loginfails:*')).toEqual(['loginfails:editor1:203.0.113.7']);
    });

    it('counts all addresses of one IPv6 network together', async () => {
      const statuses: number[] = [];
      for (let i = 1; i <= 6; i++) {
        statuses.push((await loginFrom(`2001:db8:1:2::${i}`)).status);
      }
      expect(statuses.at(-1)).toBe(429);
      expect((await loginFrom('2001:db8:1:3::1')).status).toBe(401);
    });

    it('keeps separate counters for different clients', async () => {
      for (let i = 0; i < 6; i++) await loginFrom('203.0.113.7');
      expect((await loginFrom('203.0.113.7', 'correct-password')).status).toBe(429);
      expect((await loginFrom('203.0.113.8', 'correct-password')).status).toBe(200);
    });

    it('keeps an oversized header value out of redis', async () => {
      const long = 'x'.repeat(12_000);
      await loginFrom(`${long}, 203.0.113.7`);
      expect(await redis.keys('*')).toEqual(['loginfails:editor1:203.0.113.7']);
    });
  });

  it('lets at most 6 of many parallel logins reach the password check', async () => {
    const verify = vi.mocked(hash.verifyPassword);
    verify.mockClear();
    const statuses = await Promise.all(
      Array.from({ length: 40 }, async () => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          payload: { username: 'editor1', password: 'bad' },
        });
        return res.statusCode;
      }),
    );
    expect(verify.mock.calls.length).toBeLessThanOrEqual(6);
    expect(statuses.filter((s) => s === 401)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(35);
  });
});
