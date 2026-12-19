import type { mongo } from 'mongoose';
import { User } from '../db/models/User.js';
import { Post } from '../db/models/Post.js';
import { Trip } from '../db/models/Trip.js';
import { Image } from '../db/models/Image.js';
import { Track } from '../db/models/Track.js';
import type { BootstrapLogger } from './firstAdmin.js';

export interface IndexLogger extends BootstrapLogger {
  warn: (msg: string) => void;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Create the indexes the schemas declare and log the result per collection.
 * Production runs with `autoIndex` off, so this is the only place that creates
 * them there. MongoDB ignores a request for an index that already exists, so
 * later boots and parallel replicas are harmless.
 *
 * Never throws: an index that cannot be built (e.g. a unique one over
 * duplicates) is logged, and the app starts without it. `Model.createIndexes()`
 * is avoided because it also emits the failure as an `error` event.
 */
export async function ensureIndexes(logger: IndexLogger): Promise<void> {
  for (const { collection, schema } of [User, Post, Trip, Image, Track]) {
    // Listing fails while the collection does not exist yet.
    const count = (): Promise<number> =>
      collection.indexes().then(
        (all) => all.length,
        () => 0,
      );

    const before = await count();
    let failed = 0;
    for (const [fields, options] of schema.indexes()) {
      try {
        // Same shapes at runtime; mongoose and the driver only type them differently.
        await collection.createIndex(
          fields as mongo.IndexSpecification,
          options as mongo.CreateIndexesOptions,
        );
      } catch (err) {
        failed++;
        logger.warn(
          `Index ${JSON.stringify(fields)} of ${collection.name} not created: ${message(err)}`,
        );
      }
    }
    logger.info(
      `Indexes of ${collection.name}: ${before} before, ${await count()} after, ${failed} failed`,
    );
  }
}
