import { describe, it, expect, beforeEach } from 'vitest';
import RedisMock from 'ioredis-mock';
import type { Redis } from 'ioredis';
import { clientNetwork, countLoginAttempt, clearLoginAttempts } from './rateLimit.js';

let redis: Redis;
beforeEach(() => {
  redis = new RedisMock() as unknown as Redis;
});

describe('clientNetwork', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:DB8:1:2::9', '2001:db8:1:2::/64'],
    ['2001:db8::9', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
  ])('maps %s to %s', (ip, network) => {
    expect(clientNetwork(ip)).toBe(network);
  });
});

describe('login rate limiting', () => {
  it('numbers every attempt, also when they arrive in parallel', async () => {
    const counts = await Promise.all(
      Array.from({ length: 4 }, () => countLoginAttempt(redis, 'alice:1.2.3.4', 900)),
    );
    expect(counts.sort()).toEqual([1, 2, 3, 4]);
  });

  it('sets the window TTL on the first attempt only', async () => {
    await countLoginAttempt(redis, 'bob:1.1.1.1', 900);
    const ttl1 = await redis.ttl('loginfails:bob:1.1.1.1');
    expect(ttl1).toBeGreaterThan(0);
    expect(ttl1).toBeLessThanOrEqual(900);

    await redis.expire('loginfails:bob:1.1.1.1', 100);
    await countLoginAttempt(redis, 'bob:1.1.1.1', 900);
    expect(await redis.ttl('loginfails:bob:1.1.1.1')).toBeLessThanOrEqual(100);
  });

  it('starts again at one after a successful login', async () => {
    await countLoginAttempt(redis, 'dave:9.9.9.9', 900);
    await clearLoginAttempts(redis, 'dave:9.9.9.9');
    expect(await countLoginAttempt(redis, 'dave:9.9.9.9', 900)).toBe(1);
  });
});
