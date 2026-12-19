import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useTestDatabase } from '../../tests/db.js';
import { Post } from '../db/models/Post.js';
import { User } from '../db/models/User.js';
import { Trip } from '../db/models/Trip.js';
import { Image } from '../db/models/Image.js';
import { Track } from '../db/models/Track.js';
import { ensureIndexes } from './ensureIndexes.js';

const models = [User, Post, Trip, Image, Track];

async function indexNames(model: (typeof models)[number]): Promise<string[]> {
  return (await model.collection.indexes()).map((i) => i.name!).sort();
}

describe('ensureIndexes', () => {
  useTestDatabase();

  const logger = { info: vi.fn<(msg: string) => void>(), warn: vi.fn<(msg: string) => void>() };

  // Start like prod: the collections exist, but only with the _id index.
  beforeEach(async () => {
    vi.clearAllMocks();
    for (const model of models) {
      await model.init(); // let autoIndex finish, so it cannot interfere
      await model.createCollection();
      await model.collection.dropIndexes();
    }
  });

  it('creates every index the schemas declare', async () => {
    await ensureIndexes(logger);

    expect(await indexNames(User)).toEqual(['_id_', 'username_1']);
    expect(await indexNames(Post)).toEqual([
      '_id_',
      'country_1',
      'postDate_-1',
      'searchText_text',
      'shortId_1',
      'tripId_1',
    ]);
    expect(await indexNames(Trip)).toEqual(['_id_', 'name_1', 'shortId_1']);
    expect(await indexNames(Image)).toEqual(['_id_', 'shortId_1', 'takenAt_1']);
    expect(await indexNames(Track)).toEqual(['_id_', 'shortId_1']);
    const username = (await User.collection.indexes()).find((i) => i.name === 'username_1');
    expect(username?.unique).toBe(true);

    expect(logger.info).toHaveBeenCalledWith('Indexes of users: 1 before, 2 after, 0 failed');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('changes nothing on a second run', async () => {
    await ensureIndexes(logger);
    const before = await Promise.all(models.map((m) => m.collection.indexes()));
    logger.info.mockClear();

    await ensureIndexes(logger);
    expect(await Promise.all(models.map((m) => m.collection.indexes()))).toEqual(before);
    expect(logger.info).toHaveBeenCalledWith('Indexes of users: 2 before, 2 after, 0 failed');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('works when a collection does not exist yet', async () => {
    await User.collection.drop();
    await ensureIndexes(logger);
    expect(await indexNames(User)).toEqual(['_id_', 'username_1']);
  });

  it('logs duplicates as a failure and still creates the other indexes', async () => {
    const trip = (shortId: string) => ({ shortId, name: 'Doppelt', createdAt: new Date() });
    await Trip.collection.insertMany([trip('t1'), trip('t2')]);

    await expect(ensureIndexes(logger)).resolves.toBeUndefined();

    expect(await indexNames(Trip)).toEqual(['_id_', 'shortId_1']);
    expect(await indexNames(User)).toEqual(['_id_', 'username_1']);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('E11000'));
    expect(logger.info).toHaveBeenCalledWith('Indexes of trips: 1 before, 2 after, 1 failed');
  });

  it('logs duplicate usernames without stopping the startup', async () => {
    await User.collection.insertMany([{ username: 'anna' }, { username: 'anna' }]);
    await expect(ensureIndexes(logger)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/users.*username/));
    expect(await indexNames(Post)).toHaveLength(6);
  });
});
