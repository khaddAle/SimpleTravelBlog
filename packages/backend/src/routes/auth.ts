import type { FastifyInstance, FastifyReply } from 'fastify';
import { loginRequestSchema, changePasswordRequestSchema } from '@stb/shared';
import type { Redis } from 'ioredis';
import type { Config } from '../config.js';
import type { AuthHooks } from '../auth/requireAuth.js';
import { User } from '../db/models/User.js';
import { verifyPassword, hashPassword } from '../auth/hash.js';
import { createSession, destroySession } from '../redis/sessions.js';
import { clientNetwork, countLoginAttempt, clearLoginAttempts } from '../redis/rateLimit.js';
import {
  signSessionId,
  sessionCookieOptions,
  clearSessionCookieOptions,
  SESSION_COOKIE_NAME,
} from '../auth/sessionCookie.js';
import { generateCsrfToken, CSRF_COOKIE_NAME } from '../auth/csrf.js';

// Shared by the login and the old-password check of a password change.
const LOGIN_MAX = 6;
const LOGIN_WINDOW_SECONDS = 900;

export interface AuthRouteDeps {
  redis: Redis;
  config: Config;
  hooks: AuthHooks;
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthRouteDeps): void {
  const { redis, config, hooks } = deps;
  const secure = config.nodeEnv === 'production';

  /** Create a session for the user and set both cookies on the reply. */
  async function startSession(
    reply: FastifyReply,
    user: { _id: unknown; sessionVersion?: number | null | undefined },
  ): Promise<void> {
    const csrfSecret = generateCsrfToken();
    const sid = await createSession(
      redis,
      { userId: String(user._id), csrfSecret, sessionVersion: user.sessionVersion ?? 0 },
      config.sessionTtlSeconds,
    );
    reply
      .setCookie(
        SESSION_COOKIE_NAME,
        signSessionId(sid, config.sessionCookieSecret),
        sessionCookieOptions({ maxAgeSeconds: config.sessionTtlSeconds, secure }),
      )
      // Readable (non-HttpOnly) so the SPA can echo it in the X-CSRF-Token header.
      .setCookie(CSRF_COOKIE_NAME, csrfSecret, {
        httpOnly: false,
        secure,
        sameSite: 'lax',
        path: '/',
        maxAge: config.sessionTtlSeconds,
      });
  }

  app.post('/api/auth/login', async (req, reply) => {
    const parsed = loginRequestSchema.safeParse(req.body);
    if (!parsed.success) throw app.httpErrors.badRequest('invalid credentials payload');

    const username = parsed.data.username.toLowerCase().trim();
    const rlKey = `${username}:${clientNetwork(req.ip)}`;

    // Counted before the password check, so parallel logins cannot slip past.
    const attempt = await countLoginAttempt(redis, rlKey, LOGIN_WINDOW_SECONDS);
    if (attempt > LOGIN_MAX) {
      throw app.httpErrors.tooManyRequests('too many login attempts');
    }

    const user = await User.findOne({ username });
    const ok =
      !!user &&
      !user.deactivatedAt &&
      (await verifyPassword(user.passwordHash, parsed.data.password));

    if (!ok) {
      if (attempt >= LOGIN_MAX) throw app.httpErrors.tooManyRequests('too many login attempts');
      throw app.httpErrors.unauthorized('invalid credentials');
    }

    await clearLoginAttempts(redis, rlKey);
    await startSession(reply, user);

    return { user: { id: String(user._id), username: user.username, role: user.role } };
  });

  app.get('/api/auth/me', { preHandler: hooks.requireAuth }, async (req) => {
    return { user: req.authUser };
  });

  app.post(
    '/api/auth/change-password',
    { preHandler: [hooks.requireAuth, hooks.requireCsrf] },
    async (req, reply) => {
      const parsed = changePasswordRequestSchema.safeParse(req.body);
      if (!parsed.success) throw app.httpErrors.badRequest('invalid password payload');

      const user = await User.findById(req.authUser!.id);
      if (!user) throw app.httpErrors.unauthorized('unknown user');

      // The current password must match before we rotate it.
      // Guesses are limited like a login, with a counter of their own.
      const rlKey = `password-change:${String(user._id)}`;
      const attempt = await countLoginAttempt(redis, rlKey, LOGIN_WINDOW_SECONDS);
      if (attempt > LOGIN_MAX) {
        throw app.httpErrors.tooManyRequests('too many password attempts');
      }
      if (!(await verifyPassword(user.passwordHash, parsed.data.oldPassword))) {
        if (attempt >= LOGIN_MAX) {
          throw app.httpErrors.tooManyRequests('too many password attempts');
        }
        reply.code(400);
        return { error: 'invalid_current_password' };
      }

      // Only replace the password that was just checked: an admin may have reset
      // it in the meantime, which also ended this session.
      const updated = await User.findOneAndUpdate(
        { _id: user._id, passwordHash: user.passwordHash },
        {
          $set: { passwordHash: await hashPassword(parsed.data.newPassword) },
          $inc: { sessionVersion: 1 },
        },
        { returnDocument: 'after' },
      );
      if (!updated) throw app.httpErrors.unauthorized('password was changed meanwhile');
      await clearLoginAttempts(redis, rlKey);
      // Every earlier session has ended. This browser continues with a new one;
      // keeping its old id would also keep a stolen copy of it valid.
      if (req.session) await destroySession(redis, req.session.id);
      await startSession(reply, updated);
      return { ok: true };
    },
  );

  app.post(
    '/api/auth/logout',
    { preHandler: [hooks.requireAuth, hooks.requireCsrf] },
    async (req, reply) => {
      if (req.session) await destroySession(redis, req.session.id);
      reply.clearCookie(SESSION_COOKIE_NAME, clearSessionCookieOptions(secure));
      reply.clearCookie(CSRF_COOKIE_NAME, { path: '/' });
      return { ok: true };
    },
  );
}
