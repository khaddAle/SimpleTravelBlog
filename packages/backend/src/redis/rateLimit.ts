import { isIPv6 } from 'node:net';
import type { Redis } from 'ioredis';

const attemptKey = (key: string): string => `loginfails:${key}`;

/**
 * The part of a client address that identifies one connection: the full IPv4
 * address, or the /64 network of an IPv6 address. A single IPv6 customer owns at
 * least a /64 and can switch freely between its addresses.
 */
export function clientNetwork(ip: string): string {
  if (!isIPv6(ip)) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;

  // Write out the zero groups that `::` stands for, then keep the first four.
  const [head = '', tail] = ip.split('::');
  const groups = (part: string): string[] => part.split(':').filter((g) => g !== '');
  const left = groups(head);
  const right = groups(tail ?? '');
  const zeros = Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0');
  const network = [...left, ...zeros, ...right].slice(0, 4);
  return `${network.map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

/**
 * Count one login attempt for `key` (`<username>:<client network>`) and return its
 * number within the window. Call it before the password check: the increment is
 * atomic, so parallel logins cannot share a number. The TTL is set on the first
 * attempt, so the counter expires `windowSeconds` after it.
 */
export async function countLoginAttempt(
  redis: Redis,
  key: string,
  windowSeconds: number,
): Promise<number> {
  const k = attemptKey(key);
  const count = await redis.incr(k);
  if (count === 1) {
    await redis.expire(k, windowSeconds);
  }
  return count;
}

/** Clear the counter (call on a successful login). */
export async function clearLoginAttempts(redis: Redis, key: string): Promise<void> {
  await redis.del(attemptKey(key));
}
