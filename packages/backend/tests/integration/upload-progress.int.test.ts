import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { useTestDatabase } from '../db.js';
import { buildTestApp, seedUser } from '../helpers.js';
import type { ProgressHub } from '../../src/images/progress.js';

describe('upload progress stream', () => {
  useTestDatabase();

  let app: FastifyInstance;
  afterEach(() => app.close());

  /** A promise plus its resolver, to hold a step of the route open. */
  function gate(): { opened: Promise<void>; open: () => void } {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { opened, open };
  }

  /** Start a real progress request whose `has` and `subscribe` wait for the gates. */
  async function start(gates: { has?: Promise<void>; subscribe?: Promise<void> }) {
    const unsubscribe = vi.fn();
    const has = vi.fn(async () => {
      await gates.has;
      return true;
    });
    const subscribe = vi.fn(async () => {
      await gates.subscribe;
      return unsubscribe;
    });
    const progress: ProgressHub = {
      create: async () => {},
      publish: async () => {},
      isDone: async () => false,
      has,
      subscribe,
    };
    ({ app } = await buildTestApp({}, { progress }));
    await app.listen({ host: '127.0.0.1', port: 0 });

    await seedUser({ username: 'editor1', password: 'correct-password', role: 'editor' });
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'editor1', password: 'correct-password' },
    });
    const sid = login.cookies.find((c) => c.name === 'sid')!.value;

    const socketClosed = new Promise<void>((resolve) => {
      app.server.once('connection', (socket) => socket.once('close', () => resolve()));
    });
    const req = http.get({
      host: '127.0.0.1',
      port: (app.server.address() as AddressInfo).port,
      path: '/api/images/upload/u1/progress',
      headers: { cookie: `sid=${encodeURIComponent(sid)}` },
    });
    req.on('error', () => {}); // we abort it ourselves
    const leave = async (): Promise<void> => {
      req.destroy();
      await socketClosed;
    };
    return { has, subscribe, unsubscribe, leave };
  }

  it('unsubscribes when the client leaves while the subscription is starting', async () => {
    const { opened, open } = gate();
    const { subscribe, unsubscribe, leave } = await start({ subscribe: opened });
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalled());
    await leave();
    expect(unsubscribe).not.toHaveBeenCalled();

    open();
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1));
  });

  it('does not subscribe when the client left before', async () => {
    const { opened, open } = gate();
    const { has, subscribe, leave } = await start({ has: opened });
    await vi.waitFor(() => expect(has).toHaveBeenCalled());
    await leave();

    open();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(subscribe).not.toHaveBeenCalled();
  });
});
