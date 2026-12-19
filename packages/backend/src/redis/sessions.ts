import type { Redis } from 'ioredis';
import { nanoid } from 'nanoid';

export interface SessionData {
  userId: string;
  /** Per-session secret used to derive/verify the double-submit CSRF token. */
  csrfSecret: string;
  /** The user's `sessionVersion` at login. Absent counts as 0. */
  sessionVersion?: number;
}

const sessionKey = (sid: string): string => `sess:${sid}`;

/** Create a session, returning the opaque session id (cookie value). */
export async function createSession(
  redis: Redis,
  data: SessionData,
  ttlSeconds: number,
): Promise<string> {
  const sid = nanoid(32);
  await redis.set(sessionKey(sid), JSON.stringify(data), 'EX', ttlSeconds);
  return sid;
}

export async function getSession(
  redis: Redis,
  sid: string,
): Promise<SessionData | null> {
  const raw = await redis.get(sessionKey(sid));
  if (!raw) return null;
  return JSON.parse(raw) as SessionData;
}

export async function destroySession(redis: Redis, sid: string): Promise<void> {
  await redis.del(sessionKey(sid));
}
